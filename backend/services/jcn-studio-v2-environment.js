'use strict';

/* =========================================================
   JCN APPAREL SYSTEM
   STUDIO V2 ENVIRONMENT CONFIGURATION

   Supported modes:
   - staging
   - main-local
   - normal-local

   Production remains protected until verified.
========================================================= */

const STAGING_PROJECT =
  'https://zyjjnskkwiittzrjlode.supabase.co';

const MAIN_PROJECT =
  'https://wxnhqntrydzzwzwrqghk.supabase.co';

/* =========================================================
   ENVIRONMENT ERROR
========================================================= */

class StudioEnvironmentError extends Error {

  constructor(message) {

    super(message);

    this.name = 'StudioEnvironmentError';

    this.statusCode = 503;

  }

}

/* =========================================================
   NORMALIZE SUPABASE URL
========================================================= */

function normalizeUrl(value) {

  return String(value || '')
    .trim()
    .replace(/\/+$/, '');

}

/* =========================================================
   VERIFY STUDIO REVIEW ENVIRONMENT
========================================================= */

function checkReviewEnvironment(env = process.env) {

  const mode =
    env.JCN_STUDIO_V2_REVIEW_ENV;

  const actual =
    normalizeUrl(env.SUPABASE_URL);

  const hosted =

    ['production', 'preview'].includes(
      env.VERCEL_ENV
    ) ||

    ['production', 'preview'].includes(
      env.VERCEL_TARGET_ENV
    ) ||

    env.VERCEL === '1';

  /* =======================================================
     GLOBAL ATOMIC STORE PROTECTION
  ======================================================= */

  // Explicit opt-in for production design review.
  // Payment and checkout guards remain independent.
  if (mode === 'production-review') {
    if (
      env.JCN_STUDIO_V2_PRODUCTION_REVIEW_ENABLED !== 'true' ||
      env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED !== 'true' ||
      env.JCN_STUDIO_V2_WORKFLOW_ENABLED !== 'true' ||
      env.JCN_STUDIO_V2_DB_CONFIG_ENABLED !== 'true' ||
      env.JCN_STAGING_LOCAL_ONLY === 'true' ||
      env.VERCEL !== '1' ||
      env.VERCEL_ENV !== 'production' ||
      env.NODE_ENV !== 'production' ||
      actual !== MAIN_PROJECT ||
      normalizeUrl(env.JCN_STUDIO_V2_MAIN_SUPABASE_URL) !== MAIN_PROJECT
    ) {
      throw new StudioEnvironmentError(
        'Production review configuration verification failed.'
      );
    }

    return 'production-review';
  }


  if (

    env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED !== 'true' ||

    env.NODE_ENV === 'production' ||

    hosted

  ) {

    throw new StudioEnvironmentError(
      'Studio V2 atomic review is disabled in this environment.'
    );

  }

  /* =======================================================
     01. STAGING ENVIRONMENT
  ======================================================= */

  if (mode === 'staging') {

    const pinned = normalizeUrl(
      env.JCN_STUDIO_V2_STAGING_SUPABASE_URL
    );

    if (

      actual !== STAGING_PROJECT ||

      pinned !== STAGING_PROJECT

    ) {

      throw new StudioEnvironmentError(
        'Studio V2 staging database verification failed.'
      );

    }

    return 'staging';

  }

  /* =======================================================
     02. RESTRICTED MAIN-LOCAL ENVIRONMENT
  ======================================================= */

  if (mode === 'main-local') {

    const pinned = normalizeUrl(
      env.JCN_STUDIO_V2_MAIN_SUPABASE_URL
    );

    if (

      env.JCN_STUDIO_V2_MAIN_LOCAL_ENABLED !== 'true' ||

      env.NODE_ENV !== 'development' ||

      actual !== MAIN_PROJECT ||

      pinned !== MAIN_PROJECT

    ) {

      throw new StudioEnvironmentError(
        'Studio V2 main-local database verification failed.'
      );

    }

    return 'main-local';

  }

  /* =======================================================
     03. NORMAL LOCAL ENVIRONMENT

     Allows the existing application modules to operate
     without the temporary main-local isolation guard.

     Authentication, ownership, payment validation,
     private artwork and atomic persistence remain active.
  ======================================================= */

  if (mode === 'normal-local') {

    const pinned = normalizeUrl(
      env.JCN_STUDIO_V2_MAIN_SUPABASE_URL
    );

    if (

      env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED !== 'true' ||

      env.NODE_ENV !== 'development' ||

      env.JCN_STAGING_LOCAL_ONLY === 'true' ||

      actual !== MAIN_PROJECT ||

      pinned !== MAIN_PROJECT

    ) {

      throw new StudioEnvironmentError(
        'Studio V2 normal-local database verification failed.'
      );

    }

    return 'normal-local';

  }

  /* =======================================================
     UNSUPPORTED ENVIRONMENT
  ======================================================= */

  throw new StudioEnvironmentError(
    'Unsupported Studio V2 review environment.'
  );

}

/* =========================================================
   EXPORTS
========================================================= */

module.exports = {

  checkReviewEnvironment,

  StudioEnvironmentError

};