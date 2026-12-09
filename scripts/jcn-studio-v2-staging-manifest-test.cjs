'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dotenv = require('dotenv');

async function main() {
  if (process.env.NODE_TEST_CONTEXT) throw new Error('Manual integration script: network access is forbidden under the automated test runner.');
  const root = path.resolve(__dirname, '..');
  const env = dotenv.parse(
    fs.readFileSync(path.join(root, '.env.staging.local'))
  );

  const url = new URL(env.SUPABASE_URL || '');
  const pin = new URL(
    env.JCN_STUDIO_V2_STAGING_SUPABASE_URL || ''
  );
  const key = env.SUPABASE_SERVICE_ROLE_KEY;

  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'zyjjnskkwiittzrjlode.supabase.co' ||
    pin.origin !== url.origin ||
    env.JCN_STUDIO_V2_REVIEW_ENV !== 'staging' ||
    env.JCN_STUDIO_V2_WORKFLOW_ENABLED === 'true' ||
    env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED === 'true' ||
    !key
  ) {
    throw new Error('Staging safety configuration failed.');
  }

  const dir = path.join(root, '.local-backups/studio-v2-e2e');
  const fixture = JSON.parse(
    fs.readFileSync(path.join(dir, 'fixture.json'), 'utf8')
  );

  const bytes = fs.readFileSync(path.join(dir, 'front.png'));
  const actualHash = crypto.createHash('sha256')
    .update(bytes)
    .digest('hex');

  if (actualHash !== fixture.sha256) {
    throw new Error('Artwork checksum mismatch.');
  }

  const expectedPath =
    `${fixture.customerId}/${fixture.draftId}/` +
    `${fixture.revision}/front.png`;

  if (fixture.artworkPath !== expectedPath) {
    throw new Error('Invalid artwork path.');
  }

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json'
  };

  const assets = [{
    path: fixture.artworkPath,
    sha256: fixture.sha256
  }];

  const params = {
    p_customer_id: fixture.customerId,
    p_draft_id: fixture.draftId,
    p_draft_revision: fixture.revision
  };

  // Check whether a manifest already exists.
  const read = await fetch(
    `${url.origin}/rest/v1/rpc/jcn_studio_v2_manifest_read_v1`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(params)
    }
  );

  if (!read.ok) {
    throw new Error(`Manifest read HTTP ${read.status}`);
  }

  const existing = await read.json();

  if (existing.found) {
    if (JSON.stringify(existing.assets) !== JSON.stringify(assets)) {
      throw new Error('Different manifest already committed.');
    }

    console.log('IDENTICAL MANIFEST ALREADY COMMITTED');
    return;
  }

  const response = await fetch(
    `${url.origin}/rest/v1/rpc/jcn_studio_v2_manifest_commit_v1`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...params,
        p_assets: assets
      })
    }
  );

  if (!response.ok) {
    throw new Error(`Manifest commit HTTP ${response.status}`);
  }

  const result = await response.json();

  if (result?.committed !== true) {
    throw new Error('Manifest commit was not confirmed.');
  }

  console.log('STAGING MANIFEST COMMIT PASSED');

  // Verify the committed manifest.
  const verify = await fetch(
    `${url.origin}/rest/v1/rpc/jcn_studio_v2_manifest_read_v1`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(params)
    }
  );

  if (!verify.ok) {
    throw new Error(`Manifest verification HTTP ${verify.status}`);
  }

  const saved = await verify.json();

  if (
    saved?.found !== true ||
    JSON.stringify(saved.assets) !== JSON.stringify(assets)
  ) {
    throw new Error('Committed manifest verification failed.');
  }

  console.log('STAGING MANIFEST READ-BACK PASSED');
  console.log('Artwork manifest contains one verified PNG.');
}

main().catch(error => {
  console.error('STAGING MANIFEST TEST FAILED:', error.message);
  process.exitCode = 1;
});
