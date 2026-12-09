'use strict';

// Offline configuration preflight ONLY.
// No Supabase client, server import, HTTP,
// SQL, storage, notification, or payment operations.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dotenv = require('dotenv');

const {
  checkReviewEnvironment
} = require('../backend/services/jcn-studio-v2-environment');

/* =========================================================
   01. PREFLIGHT ERROR
========================================================= */

class PreflightError extends Error {
  constructor(code) {
    super(code);
    this.name = 'PreflightError';
    this.code = code;
  }
}

const fail = code => {
  throw new PreflightError(code);
};

/* =========================================================
   02. ALLOWED CONFIGURATION
========================================================= */

const SETTINGS = Object.freeze([
  'NODE_ENV',
  'JCN_STUDIO_V2_REVIEW_ENV',
  'JCN_STUDIO_V2_MAIN_LOCAL_ENABLED',
  'JCN_STUDIO_V2_ATOMIC_STORE_ENABLED',
  'JCN_STUDIO_V2_WORKFLOW_ENABLED',
  'SUPABASE_URL',
  'JCN_STUDIO_V2_MAIN_SUPABASE_URL'
]);

const CREDENTIALS = Object.freeze([
  'SUPABASE_SERVICE_ROLE_KEY',
  'JWT_SECRET'
]);

const HOSTED = Object.freeze([
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_TARGET_ENV'
]);

const ISOLATION_FLAGS = Object.freeze([
  'JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED',
  'JCN_STUDIO_V2_MAIN_LOCAL_REVIEW_TEST_ENABLED',
  'JCN_STAGING_LOCAL_ONLY'
]);

/* =========================================================
   03. RESOLVE EXPLICIT ENVIRONMENT FILES
========================================================= */

function resolveEnvironment({
  fileEnv,
  credentialEnv,
  inherited = {},
  envFile
}) {
  const separate = credentialEnv !== undefined;

  if (
    separate &&
    Object.keys(fileEnv).some(
      key => !SETTINGS.includes(key)
    )
  ) {
    fail('LOCAL_CONFIG_MUST_CONTAIN_ONLY_PREFLIGHT_SETTINGS');
  }

  if (
    separate &&
    credentialEnv.SUPABASE_URL?.trim().replace(/\/+$/, '') !==
    fileEnv.SUPABASE_URL?.trim().replace(/\/+$/, '')
  ) {
    fail('CREDENTIAL_SOURCE_PROJECT_MISMATCH');
  }

  const env = {};

  for (const key of SETTINGS) {
    env[key] = fileEnv[key];
  }

  for (const key of CREDENTIALS) {
    env[key] = (
      separate ? credentialEnv : fileEnv
    )[key];
  }

  for (const key of HOSTED) {
    env[key] = inherited[key] || fileEnv[key];
  }

  for (const key of ISOLATION_FLAGS) {
    if (fileEnv[key] !== undefined) {
      env[key] = fileEnv[key];
    }

    if (
      inherited[key] !== undefined &&
      inherited[key] !== env[key]
    ) {
      fail('INHERITED_ENVIRONMENT_CONFLICT');
    }
  }

  for (const key of [
    ...SETTINGS,
    ...CREDENTIALS
  ]) {
    if (
      inherited[key] !== undefined &&
      inherited[key] !== env[key]
    ) {
      fail('INHERITED_ENVIRONMENT_CONFLICT');
    }
  }

  for (const source of [fileEnv, inherited]) {
    if (
      source.JCN_ENV_FILE &&
      path.resolve(source.JCN_ENV_FILE) !==
      path.resolve(envFile)
    ) {
      fail('ENV_FILE_SELECTION_CONFLICT');
    }

    if (
      Object.keys(source).some(
        key =>
          key.startsWith('DOTENV_CONFIG_') &&
          source[key]
      )
    ) {
      fail('DOTENV_OVERRIDE_NOT_ALLOWED');
    }
  }

  return Object.freeze(env);
}

/* =========================================================
   04. VERIFY LOOPBACK SERVER BINDING
========================================================= */

function verifyLoopbackBinding(serverSource) {
  const hostStart = serverSource.indexOf(
    'const HOST ='
  );

  const hostEnd = serverSource.indexOf(
    'const server = HOST',
    hostStart
  );

  if (
    hostStart < 0 ||
    hostEnd < hostStart
  ) {
    fail('LOOPBACK_BINDING_UNVERIFIED');
  }

  const hostExpression = serverSource
    .slice(hostStart, hostEnd)
    .match(/const\s+HOST\s*=\s*([^;]+);/);

  if (!hostExpression) {
    fail('LOOPBACK_BINDING_UNVERIFIED');
  }

  // Read only the declarations needed for HOST.
  // Never execute the server startup functions.

  const modeDeclaration = serverSource.match(
    /const\s+MODE\s*=\s*([^;]+);/
  );

  const localDeclaration = serverSource.match(
    /const\s+IS_LOCAL\s*=\s*([^;]+);/
  );

  function checkMode(mode) {
    const context = vm.createContext({
      process: {
        env: {
          NODE_ENV: 'development',
          JCN_STUDIO_V2_REVIEW_ENV: mode,
          JCN_STAGING_LOCAL_ONLY: 'false'
        }
      }
    });

    let source = '';

    if (modeDeclaration) {
      source += modeDeclaration[0] + '\n';
    }

    if (localDeclaration) {
      source += localDeclaration[0] + '\n';
    }

    source += hostExpression[0] + '\n';
    source += 'checkedHost = HOST;';

    try {
      vm.runInContext(
        source,
        context,
        { timeout: 1000 }
      );
    } catch {
      fail('LOOPBACK_BINDING_UNVERIFIED');
    }

    if (context.checkedHost !== '127.0.0.1') {
      fail('LOOPBACK_BINDING_REQUIRED');
    }
  }

  checkMode('main-local');

  // When the new operating mode exists,
  // verify that it remains local-only too.

  if (
    modeDeclaration &&
    localDeclaration &&
    localDeclaration[0].includes('normal-local')
  ) {
    checkMode('normal-local');
  }

  // Verify that the computed HOST is actually
  // passed into the application's listener.

  const listenerSource = serverSource.slice(hostEnd);

  const safeListener =
    /const\s+server\s*=\s*HOST\s*\?\s*app\.listen\(\s*PORT\s*,\s*HOST\s*(?:,|\))/.test(
      listenerSource
    );

  if (!safeListener) {
    fail('LOOPBACK_LISTENER_UNVERIFIED');
  }

  return true;
}

/* =========================================================
   05. VALIDATE MAIN-LOCAL SAFETY
========================================================= */

function validateSafetyPreflight({
  env,
  serverSource
}) {
  if (
    env.JCN_STUDIO_V2_REVIEW_ENV !== 'main-local'
  ) {
    fail('MAIN_LOCAL_MODE_REQUIRED');
  }

  // Reject hosted environments BEFORE project validation.
  // Preserves the original preflight error contract.

  if (
    env.VERCEL ||
    env.VERCEL_ENV ||
    env.VERCEL_TARGET_ENV
  ) {
    fail('LOCAL_RUNTIME_REQUIRED');
  }

  if (
    env.JCN_STUDIO_V2_MAIN_LOCAL_REVIEW_TEST_ENABLED === 'true' ||
    env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED === 'true'
  ) {
    fail('ISOLATION_MODE_REQUIRED');
  }

  try {
    checkReviewEnvironment(env);
  } catch {
    fail('MAIN_PROJECT_CONFIGURATION_MISMATCH');
  }

  if (
    env.JCN_STUDIO_V2_WORKFLOW_ENABLED !== 'false'
  ) {
    fail('WORKFLOW_MUST_BE_EXPLICITLY_DISABLED');
  }

  /* =======================================================
     VERIFY GUARD REGISTRATION
  ======================================================= */

  const marker =
    'function jcnMainLocalSafetyGuard(';

  const registration =
    'app.use(jcnMainLocalSafetyGuard);';

  if (
    serverSource.split(marker).length !== 2 ||
    serverSource.split(registration).length !== 2
  ) {
    fail('UNIQUE_SAFETY_GUARD_REQUIRED');
  }

  const start = serverSource.indexOf(marker);
  const end = serverSource.indexOf(registration);

  const firstAPI = serverSource.search(
    /app\.(?:get|post|patch|put|delete|use)\(\s*["']\/api/
  );

  if (
    start < 0 ||
    end <= start ||
    firstAPI < end
  ) {
    fail('SAFETY_GUARD_ORDER_INVALID');
  }

  const context = vm.createContext({
    process: {
      env: {
        JCN_STUDIO_V2_REVIEW_ENV: 'main-local',
        JCN_STUDIO_V2_MAIN_LOCAL_REVIEW_TEST_ENABLED: 'false'
      }
    }
  });

  try {
    vm.runInContext(
      serverSource.slice(start, end),
      context,
      { timeout: 1000 }
    );
  } catch {
    fail('SAFETY_GUARD_INVALID');
  }

  /* =======================================================
     VERIFY API ISOLATION
  ======================================================= */

  const allowed = [
    '/api/customer/studio/session',
    '/api/customer/studio-v2/reviews'
  ];

  const denied = [
    '/api/auth/customer-login',
    '/api/auth/admin-login',
    '/api/admin/login',
    '/api/graphic-designer/requests',
    '/api/graphic-designer/requests/test-id',
    '/api/customer/studio-v2/reviews/test-id/cart-preview',
    '/api/customer/design-requests',
    '/api/paypal',
    '/api/paypal/create-order',
    '/api/paypal/capture-order',
    '/api/paypal/success',
    '/api/paypal/cancel',
    '/api/paypal/checkout',
    '/api/paypal/create-redirect-order',
    '/api/checkout',
    '/api/customer/checkout',
    '/api/customer/orders/test-id',
    '/api/customer/notifications',
    '/api/orders',
    '/api/orders/test-id/sync-tracking',
    '/api/internal/process-email-queue',
    '/api/admin/settings',
    '/api/cashier/orders/test-id/release',
    '/api/inventory/products/test-id/adjust'
  ];

  const methods = [
    'GET',
    'HEAD',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'OPTIONS'
  ];

  for (const route of [...allowed, ...denied]) {
    for (const method of methods) {
      context.probe = {
        method,
        path: route
      };

      vm.runInContext(`
        probeResult = {
          next: false,
          status: null,
          code: null
        };

        jcnMainLocalSafetyGuard(
          probe,
          {
            set() {
              return this;
            },

            status(n) {
              probeResult.status = n;
              return this;
            },

            json(body) {
              probeResult.code = body.code;
              return this;
            }
          },
          () => {
            probeResult.next = true;
          }
        );
      `, context, {
        timeout: 1000
      });

      const shouldAllow =
        method === 'GET' &&
        allowed.includes(route);

      const result = context.probeResult;

      const invalid = shouldAllow

        ? !result.next ||
          result.status !== null

        : result.next ||
          result.status !== 503 ||
          result.code !== 'MAIN_LOCAL_SAFETY_BLOCK';

      if (invalid) {
        fail('SAFETY_GUARD_BEHAVIOR_MISMATCH');
      }
    }
  }

  verifyLoopbackBinding(serverSource);

  /* =======================================================
     OFFLINE PREFLIGHT RESULT
  ======================================================= */

  return Object.freeze({
    configuration_passed: true,
    main_project_pin_matches: true,
    guard_probe_passed: true,
    loopback_binding_verified: true,
    workflow_enabled: false,
    network_calls: 0,
    database_schema_verified: false,
    server_started: false,
    ready_for_live_mutations: false,
    designer_get_enabled_in_main_local: false
  });
}

/* =========================================================
   06. VALIDATE APPLICATION CREDENTIALS
========================================================= */

function validatePreflight({
  env,
  serverSource
}) {
  const result = validateSafetyPreflight({
    env,
    serverSource
  });

  if (
    !CREDENTIALS.every(
      key =>
        typeof env[key] === 'string' &&
        env[key].trim()
    )
  ) {
    fail('REQUIRED_CREDENTIAL_MISSING');
  }

  return Object.freeze({
    ...result,
    credential_presence_checked: true,
    credential_authenticity_verified: false
  });
}

/* =========================================================
   07. OFFLINE CLI
========================================================= */

function main(
  argv = process.argv.slice(2),
  inherited = process.env
) {
  if (
    ![2, 4].includes(argv.length) ||
    argv[0] !== '--env-file' ||
    !argv[1] ||
    (
      argv.length === 4 &&
      (
        argv[2] !== '--credentials-file' ||
        !argv[3]
      )
    )
  ) {
    fail(
      'USAGE: node scripts/jcn-studio-v2-main-preflight.cjs ' +
      '--env-file <local-env-file> ' +
      '[--credentials-file <existing-env-file>]'
    );
  }

  if (
    argv.length === 4 &&
    path.resolve(argv[1]) ===
    path.resolve(argv[3])
  ) {
    fail('SEPARATE_CONFIG_REQUIRED');
  }

  let fileEnv;
  let credentialEnv;
  let serverSource;

  try {
    fileEnv = dotenv.parse(
      fs.readFileSync(
        path.resolve(argv[1])
      )
    );

    if (argv.length === 4) {
      credentialEnv = dotenv.parse(
        fs.readFileSync(
          path.resolve(argv[3])
        )
      );
    }

    serverSource = fs.readFileSync(
      path.resolve(
        __dirname,
        '../server.js'
      ),
      'utf8'
    );

  } catch {
    fail('PREFLIGHT_INPUT_UNREADABLE');
  }

  const env = resolveEnvironment({
    fileEnv,
    credentialEnv,
    inherited,
    envFile: argv[1]
  });

  return Object.freeze({
    ...validatePreflight({
      env,
      serverSource
    }),

    configuration_scope:
      'offline-preflight-only',

    environment_sources:
      'explicit-files-only',

    separate_credential_source:
      credentialEnv !== undefined,

    inherited_conflicts_rejected: true,

    process_environment_modified: false,

    effective_settings: Object.fromEntries(
      SETTINGS.map(
        key => [key, env[key]]
      )
    )
  });
}

/* =========================================================
   08. CLI EXECUTION
========================================================= */

if (require.main === module) {
  try {
    console.log(
      JSON.stringify(
        main(),
        null,
        2
      )
    );

  } catch (error) {
    console.error(
      error instanceof PreflightError

        ? error.code

        : 'PREFLIGHT_FAILED'
    );

    process.exitCode = 1;
  }
}

/* =========================================================
   09. EXPORTS
========================================================= */

module.exports = {
  validatePreflight,
  validateSafetyPreflight,
  resolveEnvironment,
  main,
  PreflightError
};