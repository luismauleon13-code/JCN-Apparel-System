'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

const root = process.cwd();

const env = dotenv.parse(
  fs.readFileSync(
    path.join(root, '.env.staging.local')
  )
);

const expected =
  'https://zyjjnskkwiittzrjlode.supabase.co';

const required = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'JWT_SECRET',
  'JCN_STUDIO_V2_STAGING_SUPABASE_URL'
];

const missing = required.filter(
  key => !env[key]?.trim()
);

if (missing.length) {
  throw new Error(
    'Missing staging variables: ' + missing.join(', ')
  );
}

const actual = new URL(env.SUPABASE_URL).origin;
const pinned = new URL(
  env.JCN_STUDIO_V2_STAGING_SUPABASE_URL
).origin;

if (actual !== expected || pinned !== expected) {
  throw new Error('Staging project mismatch.');
}

if (env.JCN_STUDIO_V2_REVIEW_ENV !== 'staging') {
  throw new Error('Invalid staging environment.');
}

if (
  env.JCN_STUDIO_V2_WORKFLOW_ENABLED === 'true' ||
  env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED === 'true'
) {
  throw new Error('Feature flags must remain disabled.');
}

console.log('STAGING ENVIRONMENT ISOLATION CHECK PASSED');
console.log('Production credentials were not loaded.');
console.log('Server was not started.');
