'use strict';

// Phase 1F: RPC adapters only. NOT automatically mounted or enabled.
// The client must be a trusted server-side Supabase service client connected
// to a verified, isolated STAGING project. Never expose it in browser code.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/i;

class AtomicStoreError extends Error {
  constructor(message, statusCode = 503) {
    super(message);
    this.name = 'AtomicStoreError';
    this.statusCode = statusCode;
  }
}

function stagingGuard(env) {
  if (env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED !== 'true' ||
      env.JCN_STUDIO_V2_REVIEW_ENV !== 'staging' ||
      env.NODE_ENV === 'production' ||
      ['production', 'preview'].includes(env.VERCEL_ENV) ||
      ['production', 'preview'].includes(env.VERCEL_TARGET_ENV)) {
    throw new AtomicStoreError('Studio V2 atomic persistence is disabled outside approved staging.');
  }
}

function checkIdentity(customerId, draftId, revision) {
  return UUID.test(String(customerId || '')) && UUID.test(String(draftId || '')) &&
    Number.isSafeInteger(revision) && revision >= 1;
}

function makeAtomicStore({supabase, env = process.env}) {
  if (!supabase || typeof supabase.rpc !== 'function') throw new TypeError('Server-only Supabase RPC client is required.');

  async function call(name, params) {
    stagingGuard(env);
    let result;
    try { result = await supabase.rpc(name, params); }
    catch { throw new AtomicStoreError('Staging atomic RPC call failed.'); }
    if (result?.error || !result?.data) throw new AtomicStoreError('Staging atomic RPC did not confirm persistence.');
    return result.data;
  }

  return Object.freeze({
    manifestStore: Object.freeze({
      async saveIfAbsent(manifest) {
        const {customerId, draftId, revision, assets} = manifest || {};
        if (!checkIdentity(customerId, draftId, revision) ||
            !Array.isArray(assets) || assets.length < 1 || assets.length > 8 ||
            assets.some(a => typeof a?.path !== 'string' ||
              !a.path.startsWith(`${customerId}/${draftId}/${revision}/`) ||
              !/^[a-z0-9][a-z0-9_-]{0,63}\.png$/i.test(a.path.slice(`${customerId}/${draftId}/${revision}/`.length)) ||
              !HASH.test(String(a.sha256 || ''))) ||
            new Set(assets.map(a => a.path)).size !== assets.length) {
          throw new AtomicStoreError('Invalid trusted artwork manifest.', 400);
        }
        const data = await call('jcn_studio_v2_manifest_commit_v1', {
          p_customer_id: customerId, p_draft_id: draftId,
          p_draft_revision: revision, p_assets: assets
        });
        if (data.committed !== true) throw new AtomicStoreError('Artwork manifest commit not confirmed.');
        return {committed: true};
      },
      async lookupManifest({customerId, draftId, revision}) {
        if (!checkIdentity(customerId, draftId, revision)) throw new AtomicStoreError('Invalid draft identity.', 400);
        const data = await call('jcn_studio_v2_manifest_read_v1', {
          p_customer_id: customerId, p_draft_id: draftId, p_draft_revision: revision
        });
        if (data.found !== true || !Array.isArray(data.assets)) return null;
        return {customerId, draftId, revision, assets: data.assets};
      }
    }),
    async persistOnce({customerId, draftId, draftRevision, payload}) {
      if (!checkIdentity(customerId, draftId, draftRevision) ||
          !payload || payload.user_id !== customerId || payload.status !== 'Submitted' ||
          payload.revision !== 0 || payload.design_data?.source !== 'studio-v2' ||
          payload.design_data?.local_draft?.id !== draftId ||
          payload.design_data?.local_draft?.revision !== draftRevision) {
        throw new AtomicStoreError('Invalid staging designer review payload.', 400);
      }
      const data = await call('jcn_studio_v2_review_submit_once_v1', {
        p_customer_id: customerId, p_draft_id: draftId,
        p_draft_revision: draftRevision, p_payload: payload
      });
      if (!UUID.test(String(data.id || '')) || data.user_id !== customerId || data.status !== 'Submitted') {
        throw new AtomicStoreError('Staging review submission not confirmed.');
      }
      return {id: data.id, user_id: data.user_id, status: data.status};
    }
  });
}

module.exports = {makeAtomicStore, AtomicStoreError};
