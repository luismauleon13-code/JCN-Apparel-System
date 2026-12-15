"use strict";

const ENDPOINT = "/api/admin/support/settings";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MODES = new Set([
  "hybrid",
  "ai_only",
  "human_only",
  "manual_takeover"
]);

const FIELDS = [
  "expectedVersion",
  "enabled",
  "mode",
  "handoverSeconds",
  "heartbeatSeconds"
];

class SettingsError extends Error {

  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function invalid() {
  return new SettingsError("INVALID_INPUT", 400);
}

function unavailable() {
  return new SettingsError("SUPPORT_UNAVAILABLE", 503);
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) &&
    value >= min &&
    value <= max;
}

function validateUpdate(body) {

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== FIELDS.length ||
    !FIELDS.every(key => Object.hasOwn(body, key)) ||
    !integer(
      body.expectedVersion,
      0,
      Number.MAX_SAFE_INTEGER - 1
    ) ||
    typeof body.enabled !== "boolean" ||
    !MODES.has(body.mode) ||
    !integer(body.handoverSeconds, 15, 300) ||
    !integer(body.heartbeatSeconds, 60, 600)
  ) {
    throw invalid();
  }

  return {
    expectedVersion: body.expectedVersion,
    enabled: body.enabled,
    mode: body.mode,
    handoverSeconds: body.handoverSeconds,
    heartbeatSeconds: body.heartbeatSeconds
  };
}

function identity(actor) {

  if (
    !actor ||
    actor.role !== "admin" ||
    actor.status !== "active"
  ) {
    throw new SettingsError("FORBIDDEN", 403);
  }

  if (
    typeof actor.id !== "string" &&
    !Number.isSafeInteger(actor.id)
  ) {
    throw new SettingsError("FORBIDDEN", 403);
  }

  const id = String(actor.id);

  if (
    !id.trim() ||
    id.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(id)
  ) {
    throw new SettingsError("FORBIDDEN", 403);
  }

  if (
    typeof actor.presence_session_id !== "string" ||
    !UUID.test(actor.presence_session_id)
  ) {
    throw new SettingsError("SESSION_REQUIRED", 409);
  }

  return {
    id,
    sessionId: actor.presence_session_id.toLowerCase()
  };
}

function normalize(data) {

  let version = data?.settings_version;

  if (
    typeof version === "string" &&
    /^(0|[1-9]\d*)$/.test(version)
  ) {
    version = Number(version);
  }

  if (
    !data ||
    data.outcome !== "OK" ||
    typeof data.enabled !== "boolean" ||
    !MODES.has(data.mode) ||
    !integer(version, 0, Number.MAX_SAFE_INTEGER) ||
    !integer(data.handover_timeout_seconds, 15, 300) ||
    !integer(data.heartbeat_timeout_seconds, 30, 600) ||
    typeof data.updated_at !== "string" ||
    !Number.isFinite(Date.parse(data.updated_at)) ||
    (
      data.updated_by !== null &&
      (
        typeof data.updated_by !== "string" ||
        data.updated_by.length > 128
      )
    )
  ) {
    throw unavailable();
  }

  return {

    enabled: data.enabled,

    mode: data.mode,

    handoverSeconds:
      data.handover_timeout_seconds,

    heartbeatSeconds:
      data.heartbeat_timeout_seconds,

    settingsVersion: version,

    updatedAt: data.updated_at,

    updatedBy: data.updated_by
  };
}

function createSettingsService(supabase) {

  if (!supabase || typeof supabase.rpc !== "function") {
    throw new TypeError("Server database client required.");
  }

  async function execute(actor, update = null) {

    const admin = identity(actor);

    const input = update === null
      ? null
      : validateUpdate(update);

    let result;

    try {

      result = await supabase.rpc(
        "jcn_support_admin_settings_v1",
        {

          p_admin_id: admin.id,

          p_session_id: admin.sessionId,

          p_expected_version:
            input?.expectedVersion ?? null,

          p_enabled:
            input?.enabled ?? null,

          p_mode:
            input?.mode ?? null,

          p_handover_seconds:
            input?.handoverSeconds ?? null,

          p_heartbeat_seconds:
            input?.heartbeatSeconds ?? null
        }
      );

    } catch {
      throw unavailable();
    }

    if (!result || result.error) {
      throw unavailable();
    }

    if (result.data === null) {
      throw new SettingsError("SESSION_REQUIRED", 409);
    }

    if (result.data?.outcome === "STATE_CONFLICT") {
      throw new SettingsError("STATE_CONFLICT", 409);
    }

    if (result.data?.outcome === "INVALID_INPUT") {
      throw invalid();
    }

    const data = normalize(result.data);

    if (
      input &&
      (
        data.settingsVersion !== input.expectedVersion + 1 ||
        data.enabled !== input.enabled ||
        data.mode !== input.mode ||
        data.handoverSeconds !== input.handoverSeconds ||
        data.heartbeatSeconds !== input.heartbeatSeconds ||
        data.updatedBy !== admin.id
      )
    ) {
      throw unavailable();
    }

    return data;
  }

  return Object.freeze({

    read(actor) {
      return execute(actor);
    },

    save(actor, update) {
      return execute(actor, validateUpdate(update));
    }
  });
}

function createSettingsRouter(options = {}) {

  const {
    express,
    supabase,
    verifyStaffToken,
    enabled = false
  } = options;

  if (
    !express ||
    typeof express.Router !== "function" ||
    typeof verifyStaffToken !== "function" ||
    typeof enabled !== "boolean"
  ) {
    throw new TypeError("Invalid settings router configuration.");
  }

  const service = createSettingsService(supabase);
  const router = express.Router();

  function fail(res, status, code) {

    const messages = {

      SUPPORT_DISABLED:
        "Support settings are unavailable.",

      FORBIDDEN:
        "Administrator access required.",

      SESSION_REQUIRED:
        "Sign in with an active administrator session.",

      INVALID_INPUT:
        "Invalid support settings.",

      STATE_CONFLICT:
        "Settings changed. Reload before saving.",

      PAYLOAD_TOO_LARGE:
        "Settings request is too large.",

      SUPPORT_UNAVAILABLE:
        "Support settings are temporarily unavailable."
    };

    return res.status(status).json({

      success: false,

      code,

      message:
        messages[code] || messages.SUPPORT_UNAVAILABLE
    });
  }

  function gate(req, res, next) {

    res.set("Cache-Control", "no-store");

    if (!enabled) {
      return fail(res, 404, "SUPPORT_DISABLED");
    }

    next();
  }

  function wrap(handler) {

    return (req, res, next) => {

      Promise.resolve()

        .then(() => {

          if (Object.keys(req.query || {}).length) {
            throw invalid();
          }

          return handler(req);
        })

        .then(data => res.json({
          success: true,
          data
        }))

        .catch(next);
    };
  }

  function handleError(err, req, res, next) {

    if (res.headersSent) return next(err);

    res.set("Cache-Control", "no-store");

    if (err?.type === "entity.too.large") {
      return fail(res, 413, "PAYLOAD_TOO_LARGE");
    }

    if (err?.type === "entity.parse.failed") {
      return fail(res, 400, "INVALID_INPUT");
    }

    if (err instanceof SettingsError) {
      return fail(res, err.status, err.code);
    }

    return fail(res, 503, "SUPPORT_UNAVAILABLE");
  }

  router.get(
    ENDPOINT,
    gate,
    verifyStaffToken,
    wrap(req => service.read(req.staff)),
    handleError
  );

  router.get(
    '/api/admin/support/operations',
    gate,
    verifyStaffToken,
    wrap(async req => {
      // The settings read validates the active Admin presence session in DB,
      // including when the master switch is disabled.
      const settings = await service.read(req.staff);
      const states = ['ai', 'waiting', 'human', 'resolved'];
      const counts = await Promise.all(states.map(state => supabase
        .from('jcn_support_conversations').select('id', {count: 'exact', head: true})
        .eq('state', state).abortSignal(AbortSignal.timeout(5000))));
      if (counts.some(r => r.error || !Number.isSafeInteger(r.count) || r.count < 0)) throw unavailable();
      const checkpoint = await supabase.from('jcn_support_worker_checkpoint')
        .select('last_started_at,last_finished_at,last_outcome,consecutive_failures')
        .eq('id', 1).maybeSingle().abortSignal(AbortSignal.timeout(5000));
      if (checkpoint.error || !checkpoint.data) throw unavailable();
      const c = checkpoint.data;
      const time = value => value == null ? null : Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
      return {
        enabled: settings.enabled, mode: settings.mode,
        conversations: Object.fromEntries(states.map((state, i) => [state, counts[i].count])),
        worker: {
          lastStartedAt: time(c.last_started_at), lastFinishedAt: time(c.last_finished_at),
          lastOutcome: ['success', 'failure'].includes(c.last_outcome) ? c.last_outcome : null,
          consecutiveFailures: Number.isInteger(c.consecutive_failures) ? c.consecutive_failures : null
        }
      };
    }),
    handleError
  );

  router.patch(
    ENDPOINT,
    gate,
    verifyStaffToken,
    express.json({
      limit: "4kb",
      strict: true
    }),
    wrap(req => service.save(req.staff, req.body)),
    handleError
  );

  return router;
}

module.exports = {
  createSettingsService,
  createSettingsRouter
};
