'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dotenv = require('dotenv');

const { validPngBytes, MAX_BYTES } = require(
  '../backend/services/jcn-studio-v2-png-validator'
);

async function main() {
  if (process.env.NODE_TEST_CONTEXT) throw new Error('Manual integration script: network access is forbidden under the automated test runner.');
  const root = path.resolve(__dirname, '..');
  const envPath = path.join(root, '.env.staging.local');
  const dir = path.join(root, '.local-backups/studio-v2-e2e');

  const env = dotenv.parse(fs.readFileSync(envPath));

  const url = new URL(env.SUPABASE_URL || '');
  const pin = new URL(
    env.JCN_STUDIO_V2_STAGING_SUPABASE_URL || ''
  );

  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const expectedHost = 'zyjjnskkwiittzrjlode.supabase.co';

  if (
    url.protocol !== 'https:' ||
    url.hostname !== expectedHost ||
    pin.origin !== url.origin ||
    env.JCN_STUDIO_V2_REVIEW_ENV !== 'staging' ||
    env.JCN_STUDIO_V2_WORKFLOW_ENABLED === 'true' ||
    env.JCN_STUDIO_V2_ATOMIC_STORE_ENABLED === 'true' ||
    !key
  ) {
    throw new Error('Staging environment safety check failed.');
  }

  const fixture = JSON.parse(
    fs.readFileSync(path.join(dir, 'fixture.json'), 'utf8')
  );

  const bytes = fs.readFileSync(path.join(dir, 'front.png'));

  const expectedPath =
    `${fixture.customerId}/${fixture.draftId}/` +
    `${fixture.revision}/front.png`;

  if (
    fixture.artworkPath !== expectedPath ||
    fixture.revision !== 1 ||
    !validPngBytes(bytes) ||
    bytes.length > MAX_BYTES
  ) {
    throw new Error('Artwork fixture validation failed.');
  }

  const hash = crypto.createHash('sha256')
    .update(bytes)
    .digest('hex');

  if (hash !== fixture.sha256) {
    throw new Error('Local artwork checksum mismatch.');
  }

  const bucket = 'jcn-design-previews';

  const objectUrl =
    `${url.origin}/storage/v1/object/` +
    `${bucket}/${fixture.artworkPath}`;

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`
  };

  console.log('LOCAL PNG VALIDATION PASSED');

  // Upload without overwriting any existing object.
  const upload = await fetch(objectUrl, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'image/png',
      'x-upsert': 'false'
    },
    body: bytes
  });

  if (!upload.ok) {
    throw new Error(
      `Staging upload failed: HTTP ${upload.status}. ` +
      'Existing files will not be overwritten.'
    );
  }

  console.log('STAGING PRIVATE ARTWORK UPLOAD PASSED');

  // Download using authenticated private Storage access.
  const downloadUrl =
    `${url.origin}/storage/v1/object/authenticated/` +
    `${bucket}/${fixture.artworkPath}`;

  const download = await fetch(downloadUrl, {
    headers
  });

  if (!download.ok) {
    throw new Error(
      `Private artwork download failed: HTTP ${download.status}`
    );
  }

  const downloaded = Buffer.from(
    await download.arrayBuffer()
  );

  const downloadedHash = crypto.createHash('sha256')
    .update(downloaded)
    .digest('hex');

  if (
    !validPngBytes(downloaded) ||
    downloadedHash !== fixture.sha256 ||
    !downloaded.equals(bytes)
  ) {
    throw new Error('Downloaded artwork integrity mismatch.');
  }

  console.log('STAGING PRIVATE ARTWORK DOWNLOAD PASSED');
  console.log('STAGING SHA-256 VERIFICATION PASSED');
  console.log('ARTWORK UPLOAD INTEGRATION PASSED');
  console.log('Uploaded bytes:', downloaded.length);
  console.log('Test artifact is retained for controlled cleanup.');
}

main().catch(error => {
  console.error('STAGING ARTWORK TEST FAILED:', error.message);
  process.exitCode = 1;
});
