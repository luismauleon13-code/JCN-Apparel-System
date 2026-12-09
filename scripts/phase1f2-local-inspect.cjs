'use strict';
// Read-only inspection using the same fixed transport and guard as migration/tests.
const db = require('./phase1f2-local-db.cjs');
async function main() {
  db.verifyWorkspace();
  const client = db.makeClient();
  await client.verify();
  const rows = await client.run('\\ir sql/phase1f2/inspect-readonly.sql', {readonly: true});
  db.evidence('phase1f2_readonly_inspection.json', {checkedAt: new Date().toISOString(),
    target: db.TARGET, mode: 'READ ONLY', candidateSha256: db.HASH, status: 'PASS_INSPECTION_ONLY',
    migrationExecuted: false, databaseIntegrationTestsExecuted: false, metadata: rows});
  console.log('PASS_INSPECTION_ONLY');
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {main};
