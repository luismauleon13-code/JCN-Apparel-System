'use strict';

const { normalizeRequest, encodeResults, validSelection, uuid, ImageGenerationError } = require('../services/jcn-studio-v2-ai-design');

const endpoint = '/api/customer/studio-v2/ai-design';

module.exports = function registerStudioAIDesign({
  app, verifyCustomerToken, verifyStaffToken, allowRoles, env = process.env, provider, quota, readCatalog, timeoutMs = 90_000
}) {
  const enabled = () => env.JCN_STUDIO_AI_DESIGN_ENABLED === 'true';
  const available = () => typeof provider?.generate === 'function';
  const paid = () => env.JCN_STUDIO_AI_PAID_ENABLED === 'true' &&
    env.VERCEL_ENV !== 'preview' && env.VERCEL_TARGET_ENV !== 'preview' &&
    quota?.ready !== false && provider?.priced !== false &&
    typeof quota?.reserve === 'function' && typeof readCatalog === 'function';
  if (verifyStaffToken && allowRoles) {
    require('./jcn-studio-v2-ai-admin')({ app, verifyStaffToken, allowRoles, quota,
      paidEnabled: () => enabled() && paid() && available() });
  }
  const noCache = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  const authWhenEnabled = (req, res, next) =>
    enabled() ? verifyCustomerToken(req, res, next) : next();

  app.get(endpoint + '/status', noCache, verifyCustomerToken, async (req, res) => {
    if (!uuid.test(req.customer?.id)) return res.status(403).json({ code: 'customer_required' });
    const capability = { enabled: enabled(), available: enabled() && available(), paid: enabled() && paid() };
    if (quota?.status) {
      try {
        const credits = await quota.status(req.customer.id);
        if (!Number.isInteger(credits?.remaining) || !Number.isInteger(credits.limit)) throw Error();
        return res.json({ ...capability, paid: capability.paid && !credits.reason, credits });
      } catch {
        return res.json({ ...capability, paid: false, credits: { limit: quota.customerLimit, reason: 'unavailable' } });
      }
    }
    res.json(capability);
  });

  app.post(endpoint + '/generate', noCache, authWhenEnabled, async (req, res) => {
    if (!enabled()) return res.status(404).json({ code: 'disabled' });
    if (!available()) return res.status(503).json({ code: 'provider_unavailable' });
    if (!paid()) return res.status(503).json({ code: 'generation_disabled' });
    if (req.get('X-JCN-Confirm') !== 'one-credit') return res.status(400).json({ code: 'confirmation_required' });
    const request = normalizeRequest(req.body);
    const customer = req.customer?.id;
    const requestId = req.get('Idempotency-Key');
    if (!uuid.test(customer)) return res.status(403).json({ code: 'customer_required' });
    if (!request || !uuid.test(requestId)) return res.status(400).json({ code: 'invalid_request' });

    try {
      if (!await validSelection(req.body.selection, request.garment, readCatalog)) {
        return res.status(409).json({ code: 'invalid_selection' });
      }
      if (res.destroyed) return;
      const result = await quota.reserve(customer, requestId);
      if (result === 'duplicate' || result === 'busy') return res.status(409).json({ code: result });
      if (result === 'quota_exceeded' || result === 'global_limit') return res.status(429).json({ code: result });
      if (['owner_restricted','budget','paused'].includes(result)) return res.status(503).json({ code: 'generation_disabled' });
      if (result !== 'reserved') throw Error('Reservation unavailable');
    } catch {
      return res.status(503).json({ code: 'quota_unavailable' });
    }
    if (res.destroyed) {
      try { await quota.finish(customer, requestId, 'cancelled'); } catch { /* reservation retained */ }
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeoutMs);
    res.once('close', abort);
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    let results, micros, received = false;
    let failure;
    try {
      const images = await Promise.race([provider.generate(request, { signal }), aborted]);
      received = true;
      micros = images.estimatedMicros;
      results = encodeResults(images);
    } catch (error) {
      failure = signal.aborted ? 'timeout' : 'generation_failed';
      if (!signal.aborted && error instanceof ImageGenerationError) failure = error.message;
    } finally {
      clearTimeout(timer);
      res.off('close', abort);
    }
    // Explicit rejections release both holds. Invalid output releases only the
    // customer credit. Transport uncertainty keeps both holds. Never retry a POST.
    const rejected = ['rate_limit','provider_auth','billing','prompt_rejected'].includes(failure);
    let outcome = 'delivered';
    if (rejected) outcome = 'rejected';
    else if ((received && (!results?.length || failure)) || failure === 'invalid_image') outcome = 'invalid';
    else if (failure || res.destroyed) outcome = 'uncertain';
    let credits;
    try {
      credits = await quota.finish(customer, requestId, outcome, micros);
    } catch {
      // An unconfirmed settlement still holds the reservation. Deliver usable
      // artwork once and require fresh capability discovery for the next call.
      credits = { reason: 'unavailable' };
    }
    if (res.destroyed) return;
    if (!failure) return res.json({ results, credits });
    const statuses = { timeout: 504, rate_limit: 429, provider_auth: 503, billing: 503,
      invalid_image: 502, prompt_rejected: 422, generation_failed: 502 };
    const code = Object.hasOwn(statuses, failure) ? failure : 'generation_failed';
    return res.status(statuses[code]).json({ code, credits });
  });
};
