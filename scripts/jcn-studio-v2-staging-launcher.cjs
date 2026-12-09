'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
const envPath = path.join(root, '.env.staging.local');
const expected = 'https://zyjjnskkwiittzrjlode.supabase.co';

if (!fs.existsSync(envPath)) {
  throw new Error('Missing .env.staging.local');
}

const staging = dotenv.parse(fs.readFileSync(envPath));

const required = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'JWT_SECRET',
  'JCN_STUDIO_V2_STAGING_SUPABASE_URL'
];

for (const key of required) {
  if (!staging[key]) {
    throw new Error(`Missing staging variable: ${key}`);
  }
}

function origin(value) {
  return new URL(String(value).trim()).origin;
}

if (
  origin(staging.SUPABASE_URL) !== expected ||
  origin(staging.JCN_STUDIO_V2_STAGING_SUPABASE_URL) !== expected ||
  staging.JCN_STUDIO_V2_REVIEW_ENV !== 'staging'
) {
  throw new Error('Staging identity verification failed.');
}

const cleanEnv = {};

for (const key of [
  'PATH', 'Path', 'SystemRoot', 'WINDIR',
  'TEMP', 'TMP', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA',
  'ComSpec', 'PATHEXT'
]) {
  if (process.env[key]) {
    cleanEnv[key] = process.env[key];
  }
}

Object.assign(cleanEnv, staging);

for (const key of Object.keys(cleanEnv)) {
  if (/PAYPAL|EMAIL|SMTP|GMAIL|AFTERSHIP|OPENAI|CRON|WEBHOOK|SMS/i.test(key)) {
    delete cleanEnv[key];
  }
}

Object.assign(cleanEnv, {
  JCN_ENV_FILE: envPath,
  JCN_EMAIL_ENABLED: 'false',
  JCN_STAGING_LOCAL_ONLY: 'true',
  JCN_STUDIO_V2_REVIEW_ENV: 'staging',
  JCN_STUDIO_V2_WORKFLOW_ENABLED:
  staging.JCN_STUDIO_V2_WORKFLOW_ENABLED === 'true'
    ? 'true'
    : 'false',

JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:
  staging.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED === 'true'
    ? 'true'
    : 'false',

    JCN_STUDIO_V2_COD_ENABLED:
  staging.JCN_STUDIO_V2_COD_ENABLED === 'true'
    ? 'true'
    : 'false',

JCN_STUDIO_V2_DB_CONFIG_ENABLED:
  staging.JCN_STUDIO_V2_DB_CONFIG_ENABLED === 'true'
    ? 'true'
    : 'false',

JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED: 'false',
JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'false',
JCN_STUDIO_V2_MAIN_LOCAL_REVIEW_TEST_ENABLED: 'false',
  NODE_ENV: 'development',
  PORT: '5000',
  VERCEL: '',
  VERCEL_ENV: '',
  VERCEL_TARGET_ENV: ''
});

console.log('STAGING LAUNCHER PREFLIGHT PASSED');
console.log('Target:', expected);
console.log('Host: 127.0.0.1');
console.log('Port: 5000');
console.log(
  'Studio V2 workflow:',
  cleanEnv.JCN_STUDIO_V2_WORKFLOW_ENABLED === 'true'
    ? 'ENABLED (STAGING ONLY)'
    : 'disabled'
);

console.log(
  'Atomic store:',
  cleanEnv.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED === 'true'
    ? 'ENABLED (STAGING ONLY)'
    : 'disabled'
);
console.log(
  'Customized COD:',
  cleanEnv.JCN_STUDIO_V2_COD_ENABLED === 'true'
    ? 'ENABLED (STAGING ONLY)'
    : 'disabled'
);

if (!process.argv.includes('--start')) {
  console.log('No server started (dry-run only).');
}

if (process.argv.includes('--start')) {
  const result = spawnSync(
    process.execPath,
    ['server.js'],
    {
      cwd: root,
      env: cleanEnv,
      stdio: 'inherit'
    }
  );

  process.exitCode = result.status ?? 1;
}
