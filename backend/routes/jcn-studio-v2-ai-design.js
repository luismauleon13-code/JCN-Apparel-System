'use strict';

const { normalizeRequest, encodeResults, validSelection, uuid, ImageGenerationError } = require('../services/jcn-studio-v2-ai-design');

const endpoint = '/api/customer/studio-v2/ai-design';

module.exports = function registerStudioAIDesign({
  app, verifyCustomerToken, env = process.env, provider, quota, readCatalog, timeoutMs = 90_000
}) {
  const enabled = () => env.JCN_STUDIO_AI_DESIGN_ENABLED === 'true';
  const available = () => typeof provider?.generate === 'function';
  const paid = () => env.JCN_STUDIO_AI_PAID_ENABLED === 'true' &&
    env.VERCEL_ENV !== 'preview' && env.VERCEL_TARGET_ENV !== 'preview' &&
    typeof quota?.reserve === 'function' && typeof readCatalog === 'function';
  const noCache = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  const authWhenEnabled = (req, res, next) =>
    enabled() ? verifyCustomerToken(req, res, next) : next();

  app.get(endpoint + '/status', noCache, authWhenEnabled, (_req, res) => {
    res.json({ enabled: enabled(), available: enabled() && available(), paid: enabled() && paid() });
  });

  app.post(endpoint + '/generate', noCache, authWhenEnabled, async (req, res) => {
    if (!enabled()) return res.status(404).json({ code: 'disabled' });
    if (!available()) return res.status(503).json({ code: 'provider_unavailable' });
    if (!paid()) return res.status(503).json({ code: 'generation_disabled' });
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
      if (result === 'quota_exceeded') return res.status(429).json({ code: result });
      if (result !== 'reserved') throw Error('Reservation unavailable');
    } catch {
      return res.status(503).json({ code: 'quota_unavailable' });
    }
    if (res.destroyed) return;

    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeoutMs);
    res.once('close', abort);
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    let results;
    let failure;
    try {
      const images = await Promise.race([provider.generate(request, { signal }), aborted]);
      results = encodeResults(images);
    } catch (error) {
      failure = signal.aborted ? 'timeout' : 'generation_failed';
      if (!signal.aborted && error instanceof ImageGenerationError) failure = error.message;
    } finally {
      clearTimeout(timer);
      res.off('close', abort);
    }
    // Keep the full lease after an uncertain outcome. Finishing never refunds the reservation.
    if (failure !== 'timeout' && failure !== 'generation_failed') {
      try { await quota.finish(customer, requestId); } catch { /* lease expires automatically */ }
    }
    if (res.destroyed) return;
    if (!failure) return res.json({ results });
    const statuses = { timeout: 504, rate_limit: 429, provider_auth: 503, billing: 503,
      invalid_image: 502, prompt_rejected: 422, generation_failed: 502 };
    const code = Object.hasOwn(statuses, failure) ? failure : 'generation_failed';
    return res.status(statuses[code]).json({ code });
  });
};
