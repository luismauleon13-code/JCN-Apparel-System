'use strict';
// Aggregate presence only. No staff or session identifiers leave the service.
function createStaffAvailabilityReader(db, { now = Date.now } = {}) {
  let cached = 'unknown', validUntil = 0, inFlight = null;
  const read = async () => {
    try {
      const settings = await db.from('jcn_support_settings')
        .select('enabled,mode,heartbeat_timeout_seconds').eq('id',1).single()
        .abortSignal(AbortSignal.timeout(1500));
      const s = settings.data;
      if (settings.error || !s || s.enabled !== true) return 'unknown';
      if (s.mode === 'ai_only') return 'ai_only';
      if (!['hybrid','human_only','manual_takeover'].includes(s.mode) ||
          !Number.isInteger(s.heartbeat_timeout_seconds) ||
          s.heartbeat_timeout_seconds < 30 || s.heartbeat_timeout_seconds > 600) return 'unknown';
      const agents = await db.from('jcn_support_agents').select('agent_id').limit(33)
        .abortSignal(AbortSignal.timeout(1500));
      // Bounded work. Never report offline from a truncated list or failed read.
      if (agents.error || !Array.isArray(agents.data) || agents.data.length > 32) return 'unknown';
      const ids = [...new Set(agents.data.map(a => a.agent_id))];
      if (ids.some(id => typeof id !== 'string' || !id.trim())) return 'unknown';
      if (!ids.length) return 'offline';
      const check = async (id, available) => {
        const r = await db.rpc('jcn_support_live_agent_v1', {
          p_agent_id: id, p_session_id: null, p_require_available: available,
          p_ttl_seconds: s.heartbeat_timeout_seconds
        }).abortSignal(AbortSignal.timeout(1500));
        return r.error || typeof r.data !== 'boolean' ? null : r.data;
      };
      const available = await Promise.all(ids.map(id => check(id, true)));
      if (available.includes(true)) return 'available';
      if (available.includes(null)) return 'unknown';
      const online = await Promise.all(ids.map(id => check(id, false)));
      if (online.includes(true)) return 'unavailable';
      return online.includes(null) ? 'unknown' : 'offline';
    } catch { return 'unknown'; }
  };
  return function readStaffAvailability() {
    if (inFlight) return inFlight;
    if (now() < validUntil) return Promise.resolve(cached);
    inFlight = read().then(value => {
      cached = value;
      validUntil = now() + (value === 'unknown' ? 3000 : 10000);
      return value;
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
}
module.exports = { createStaffAvailabilityReader };
