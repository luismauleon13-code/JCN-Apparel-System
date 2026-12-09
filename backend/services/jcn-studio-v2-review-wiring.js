
'use strict';

/* =========================================================
   JCN STUDIO V2 — REVIEW SERVICE WIRING

   Supports:
   - Verified staging environment
   - Verified main-local environment
   - Private artwork storage
   - Atomic database persistence

   Does not register HTTP routes.
========================================================= */

const {
  makeAtomicStore
} = require('../repositories/jcn-studio-v2-atomic-store');

const {
  createArtworkVerifier
} = require('./jcn-studio-v2-artwork-verifier');

const {
  createArtworkUploadService
} = require('./jcn-studio-v2-artwork-upload');

const {
  createJCNStudioV2ReviewRepository
} = require('../repositories/jcn-studio-v2-review-repository');

const {
  checkReviewEnvironment
} = require('./jcn-studio-v2-environment');

class ReviewWiringError extends Error {
  constructor(message) {
    super(message);

    this.name = 'ReviewWiringError';
    this.statusCode = 503;
  }
}

/* =========================================================
   ENVIRONMENT VERIFICATION

   Preserve the legacy function name because other
   backend modules still import checkStagingEnvironment.
========================================================= */

function checkStagingEnvironment(env = process.env) {
  try {
    return checkReviewEnvironment(env);

  } catch (error) {
    throw new ReviewWiringError(
      error.message ||
      'Studio V2 review environment verification failed.'
    );
  }
}

/* =========================================================
   CREATE REVIEW SERVICES
========================================================= */

function createStudioV2ReviewWiring({
  supabase,
  env = process.env
} = {}) {

  // Reject unauthorized runtime configurations.
  checkStagingEnvironment(env);

  // Require a trusted server-side Supabase client.
  if (
    typeof supabase?.from !== 'function' ||
    typeof supabase?.rpc !== 'function' ||
    typeof supabase?.storage?.from !== 'function'
  ) {
    throw new TypeError(
      'Trusted server-side Supabase client with ' +
      'database, RPC, and private storage is required.'
    );
  }

  // Atomic manifest and review submission operations.
  const atomic = makeAtomicStore({
    supabase,
    env
  });

  // Verify uploaded artwork against saved manifests.
  const verifyArtwork = createArtworkVerifier({
    lookupManifest: atomic.manifestStore.lookupManifest,
    storage: supabase.storage
  });

  // Manage artwork uploads and committed manifests.
  const uploadArtwork = createArtworkUploadService({
    storage: supabase.storage,
    manifestStore: atomic.manifestStore,
    lookupManifest: atomic.manifestStore.lookupManifest
  });

  // Prepare and persist designer review requests.
  const repository =
    createJCNStudioV2ReviewRepository({
      supabase,
      env,
      verifyArtwork,
      persistOnce: atomic.persistOnce
    });

  return Object.freeze({
    uploadArtwork,
    repository
  });
}

/* =========================================================
   EXPORTS
========================================================= */

module.exports = {
  createStudioV2ReviewWiring,
  checkStagingEnvironment,
  ReviewWiringError
};
