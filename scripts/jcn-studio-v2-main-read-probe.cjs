
'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');

const PROJECT =
  'https://wxnhqntrydzzwzwrqghk.supabase.co';

const TARGET =
  '/rest/v1/graphic_design_requests?select=id&limit=0';

const TIMEOUT_MS = 5000;

function readAnonKey() {
  const text = fs.readFileSync('.env', 'utf8');

  const match = text.match(
    /^SUPABASE_ANON_KEY\s*=\s*(.+)$/m
  );

  if (!match) {
    throw new Error('ANON_KEY_NOT_CONFIGURED');
  }

  const key = match[1].trim().replace(/^["']|["']$/g, '');

  if (!key) {
    throw new Error('ANON_KEY_EMPTY');
  }

  return key;
}

async function main() {
  const url = new URL(TARGET, PROJECT);

  assert.equal(url.origin, PROJECT);
  assert.equal(
    url.pathname,
    '/rest/v1/graphic_design_requests'
  );
  assert.equal(url.searchParams.get('select'), 'id');
  assert.equal(url.searchParams.get('limit'), '0');

  if (!process.argv.includes('--execute')) {
    console.log(JSON.stringify({
      result: 'READY_FOR_LIVE_AUTHORIZATION',
      method: 'GET',
      target: url.origin + url.pathname,
      timeout_ms: TIMEOUT_MS,
      redirects: 'reject',
      network_calls: 0
    }, null, 2));

    return;
  }

  const key = readAnonKey();

  const response = await fetch(url, {
    method: 'GET',

    redirect: 'error',

    signal: AbortSignal.timeout(TIMEOUT_MS),

    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json'
    }
  });

  if (response.status !== 200) {
    console.log(JSON.stringify({
      result: 'FAILED',
      http_status: response.status
    }));
    process.exitCode = 1;
    return;
  }

  const body = await response.json();

  assert.deepEqual(body, []);

  console.log(JSON.stringify({
    result: 'PASS',
    http_status: 200,
    returned_rows: 0,
    timestamp: new Date().toISOString()
  }, null, 2));
}

main().catch(() => {
  console.error('READ_ONLY_PROBE_FAILED');
  process.exitCode = 1;
});
