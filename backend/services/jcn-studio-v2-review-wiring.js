'use strict';

// Phase 1G — isolated composition only. This module registers NO HTTP routes.
// Use only with a trusted server-side Supabase service-role client in a
// separately verified STAGING project. Never import from browser code.
const {makeAtomicStore} = require('../repositories/jcn-studio-v2-atomic-store');
const {createArtworkVerifier} = require('./jcn-studio-v2-artwork-verifier');
const {createArtworkUploadService} = require('./jcn-studio-v2-artwork-upload');
const {createJCNStudioV2ReviewRepository} = require('../repositories/jcn-studio-v2-review-repository');

class ReviewWiringError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewWiringError';
    this.statusCode = 503;
  }
}

function checkStagingEnvironment(env) {
  const actual = String(env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const pinned = String(env.JCN_STUDIO_V2_STAGING_SUPABASE_URL || '').trim().replace(/\/$/, '');

  if (
    env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED !== 'true' ||
    env.JCN_STUDIO_V2_REVIEW_ENV !== 'staging' ||
    env.NODE_ENV === 'production' ||
    ['production', 'preview'].includes(env.VERCEL_ENV) ||
    ['production', 'preview'].includes(env.VERCEL_TARGET_ENV) ||
    !actual || !pinned || actual !== pinned ||
    !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(actual)
  ) {
    throw new ReviewWiringError('Studio V2 review is disabled unless the isolated staging Supabase origin is explicitly pinned.');
  }
}

/**
 * Returns services; does not mount a route, upload assets, or perform SQL writes.
 * The caller must separately enforce authenticated customer identity, request
 * byte limits, CSRF/origin policies as applicable, and safe image decoding.
 *
 * This staging-only wiring intentionally does not accept an HTTP `app` object.
 */
function createStudioV2ReviewWiring({supabase, env = process.env}) {
  checkStagingEnvironment(env);
  if (typeof supabase?.from !== 'function' || typeof supabase?.rpc !== 'function' ||
      typeof supabase?.storage?.from !== 'function') {
    throw new TypeError('Trusted server-side Supabase client with database, RPC and private storage is required.');
  }

  const atomic = makeAtomicStore({supabase, env});
  const verifyArtwork = createArtworkVerifier({
    lookupManifest: atomic.manifestStore.lookupManifest,
    storage: supabase.storage
  });
  const uploadArtwork = createArtworkUploadService({
  storage: supabase.storage,
  manifestStore: atomic.manifestStore,
  lookupManifest: atomic.manifestStore.lookupManifest
});
  const repository = createJCNStudioV2ReviewRepository({
    supabase,
    env,
    verifyArtwork,
    persistOnce: atomic.persistOnce
  });

  // Individual methods retain Phase 1F's runtime staging guard. An origin
  // pin here is NOT proof that a deployment is safe: verify credentials and
  // project identity independently before ever mounting HTTP routes.
  return Object.freeze({uploadArtwork, repository});
}

module.exports = {createStudioV2ReviewWiring, checkStagingEnvironment, ReviewWiringError};
