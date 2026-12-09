'use strict';
// Entirely offline: in-memory transport, filesystem reads, and code/SQL safety assertions.
// This file cannot run the live integration suite and never launches psql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const db = require('../scripts/phase1f2-local-db.cjs');
const integration = require('../scripts/phase1f2-integration.cjs');
const identity = {...db.TARGET, version: 190000};
function fakeClient(response) {
  const calls = [];
  const client = db.makeClient(async sql => {
    calls.push(sql);
    if (sql === db.IDENTITY) return typeof response === 'function' ? response() :
      {code: 0, stdout: JSON.stringify({identity: response}) + '\n', stderr: ''};
    return {code: 0, stdout: '{"migration":"stub_only"}\n', stderr: ''};
  });
  return {client, calls};
}
for (const key of Object.keys(identity)) {
  for (const [variant, value] of [['missing', undefined], ['null', null], ['mismatched', key === 'port' ? 6543 : 'invalid']]) {
    test(`negative gate: ${variant} ${key} prevents migration dispatch`, async () => {
      const {client, calls} = fakeClient({...identity, [key]: value});
      await assert.rejects(db.applyReviewed(client), /WRONG_TARGET/);
      assert.deepEqual(calls, [db.IDENTITY]);
    });
  }
}
for (const [label, result] of [
  ['authentication failure', {code: 2, stdout: '', stderr: 'FATAL: 28P01'}],
  ['SQL identity exception', {code: 3, stdout: '', stderr: 'ERROR: P0001'}],
  ['missing identity row', {code: 0, stdout: '', stderr: ''}],
  ['malformed identity output', {code: 0, stdout: 'invalid JSON', stderr: ''}]
]) {
  test(`negative gate: ${label} prevents migration dispatch`, async () => {
    const {client, calls} = fakeClient(() => result);
    await assert.rejects(db.applyReviewed(client));
    assert.deepEqual(calls, [db.IDENTITY]);
  });
}
test('valid identity dispatches only the fixed migration driver', async () => {
  const {client, calls} = fakeClient(identity);
  await db.applyReviewed(client);
  assert.deepEqual(calls, [db.IDENTITY, '\\ir sql/phase1f2/apply-approved.sql']);
});
test('SQL failure is propagated rather than reported as success', async () => {
  const client = db.makeClient(async sql => sql === db.IDENTITY
    ? {code: 0, stdout: JSON.stringify({identity}), stderr: ''}
    : {code: 3, stdout: '', stderr: 'ERROR: 23505'});
  await assert.rejects(db.applyReviewed(client), error => error.exitCode === 3 && error.sqlstate === '23505');
});
test('strict CLI rejects missing approval, arbitrary targets and SQL before any connection', async () => {
  for (const args of [[], ['apply'], ['test'], ['apply', '--approved', '--host', 'remote'], ['inspect'], ['test', '--approved', 'extra']]) {
    await assert.rejects(db.main(args), /approval required/);
  }
});
test('fixed connection arguments and no password prompt/startup rc', () => {
  assert.deepEqual(db.connectionArgs(), ['-X', '-w', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres',
    '-d', 'jcn_studio_v2_test', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-q', '-A', '-t', '-f', '-']);
});
test('remote PostgreSQL environment and inherited credentials cannot reach libpq', () => {
  const env = db.environment({PATH: 'ordinary', PGHOST: 'remote', PGHOSTADDR: '203.0.113.1',
    PGPORT: '6543', PGDATABASE: 'production', PGUSER: 'remote', PGPASSWORD: 'SYNTHETIC_NOT_A_SECRET',
    PGSERVICE: 'production', PGSERVICEFILE: 'remote.conf', PGOPTIONS: '-c search_path=unsafe'});
  assert.equal(env.PATH, 'ordinary');
  for (const key of ['PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSERVICE', 'PGSERVICEFILE']) {
    assert.equal(env[key], undefined);
  }
  assert.equal(env.PGOPTIONS, '-c default_transaction_read_only=off');
});
test('guard raises a null-safe SQL exception and never uses psql quit', () => {
  const sql = db.guard();
  assert.match(sql, /\\set ON_ERROR_STOP on/);
  assert.match(sql, /RAISE EXCEPTION USING ERRCODE = 'P0001'/);
  assert.doesNotMatch(sql, /\\(?:quit|q)\b/);
  for (const token of ["current_database() IS DISTINCT FROM 'jcn_studio_v2_test'",
    "session_user IS DISTINCT FROM 'postgres'", "current_user IS DISTINCT FROM 'postgres'",
    "inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet", 'inet_server_port() IS DISTINCT FROM 5432',
    "current_setting('server_version_num', true)", 'IS DISTINCT FROM true']) assert.ok(sql.includes(token));
  const core = db.read('scripts/phase1f2-local-db.cjs');
  assert.ok(core.indexOf("child.stdin.write(guard() + '\\n')") > 0);
});
test('reviewed include chain has no remote connections, shell escapes, role changes or destructive commands', () => {
  const visited = [];
  function walk(file) {
    visited.push(file);
    const source = db.read(file);
    const noComments = source.replace(/--[^\n]*/g, '');
    assert.doesNotMatch(noComments, /\b(?:CREATE|ALTER|DROP)\s+(?:ROLE|USER|DATABASE)\b/i);
    assert.doesNotMatch(noComments, /\b(?:DROP|TRUNCATE)\s+(?:TABLE|SCHEMA|DATABASE|public\.)/i);
    assert.doesNotMatch(noComments, /^\s*\\(?:connect|c|!|copy|o|w)\b/im);
    assert.doesNotMatch(noComments, /\b(?:dblink|postgres_fdw)\b|https?:\/\/|postgres(?:ql)?:\/\//i);
    for (const match of source.matchAll(/^\\ir\s+(\S+)\s*$/gm)) {
      const included = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
      assert.ok(included.startsWith('sql/'));
      walk(included);
    }
  }
  walk('sql/phase1f2/apply-approved.sql');
  assert.deepEqual(visited, ['sql/phase1f2/apply-approved.sql', 'sql/phase1f2/local-guard.sql',
    'sql/phase1f2/preflight.sql', db.CANDIDATE, 'sql/phase1f2/verify-catalog.sql',
    'sql/phase1f2/inspect-readonly.sql', 'sql/phase1f2/preflight.sql']);
});
test('candidate remains byte-for-byte unchanged', () => {
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(db.ROOT, db.CANDIDATE))).digest('hex'), db.HASH);
});
test('fixture reference no longer creates or modifies cluster roles', () => {
  assert.doesNotMatch(db.read('sql/phase1f2/local-fixtures.sql'), /\b(?:CREATE|ALTER|DROP)\s+ROLE/i);
  assert.doesNotMatch(db.read('sql/phase1f2/preflight.sql'), /jcn_phase1f2_public_probe/);
  const catalog = db.read('sql/phase1f2/verify-catalog.sql');
  assert.match(catalog, /aclexplode/); assert.match(catalog, /acldefault/);
});
test('unique run identifiers and strict seed inserts prevent ownership collisions', () => {
  const a = integration.makeContext(), b = integration.makeContext();
  assert.notEqual(a.id, b.id); assert.notEqual(a.owner, b.owner);
  const identifiers = [a.id, a.owner, a.other, ...Object.values(a.cases).flatMap(c => [c.draft, c.objectId])];
  assert.equal(new Set(identifiers).size, identifiers.length);
  const sql = integration.seedSQL(a);
  assert.doesNotMatch(sql, /ON CONFLICT|UPDATE|DELETE|TRUNCATE/i);
  assert.match(sql, /BEGIN;/); assert.match(sql, /COMMIT;/);
});
test('cleanup is identifier-scoped, ownership-checked, ordered and contains no broad deletion', () => {
  const ctx = integration.makeContext();
  const sql = integration.cleanupSQL(ctx);
  assert.doesNotMatch(sql, /TRUNCATE|DROP\s|CASCADE/i);
  const deletes = [...sql.matchAll(/DELETE FROM\s+(\S+)\s+([^;]+);/g)];
  assert.equal(deletes.length, 5);
  assert.deepEqual(deletes.map(m => m[1]), ['public.jcn_studio_v2_review_keys', 'public.graphic_design_requests',
    'public.jcn_studio_v2_artwork_manifests', 'storage.objects', 'public.customer_users']);
  for (const match of deletes) assert.match(match[2], /^WHERE /);
  assert.ok(sql.indexOf('Cleanup customer ownership mismatch') < sql.indexOf('DELETE FROM'));
  assert.ok(sql.indexOf('Cleanup foreign request reference') < sql.indexOf('DELETE FROM'));
  assert.ok(sql.includes(ctx.marker)); assert.ok(sql.includes(ctx.owner));
  assert.match(sql, /id=ANY\(owned_requests\)/);
  assert.match(integration.cleanupCountsSQL(ctx), /seed_remaining/);
});
test('PowerShell wrapper requires approval and propagates runner failures', () => {
  const ps = db.read('scripts/phase1f2-apply-approved.ps1');
  assert.match(ps, /if \(-not \$Approved\) \{ throw/);
  assert.match(ps, /if \(\$LASTEXITCODE -ne 0\) \{ throw/);
  assert.doesNotMatch(ps, /supabase|vercel|git push|git merge/i);
});
test('cleanup refuses missing, empty, foreign or duplicate identifier scopes', () => {
  const good = integration.makeContext();
  const duplicate = structuredClone(good);
  duplicate.cases.retry.objectId = duplicate.cases.manifest.objectId;
  const foreign = structuredClone(good);
  foreign.cases.retry.path = `${good.other}/${foreign.cases.retry.draft}/7/artwork.png`;
  for (const bad of [null, {}, {...good, cases: {}}, {...good, owner: ''}, {...good, marker: 'foreign'}, duplicate, foreign]) {
    assert.throws(() => integration.cleanupSQL(bad), /synthetic/);
    assert.throws(() => integration.seedSQL(bad), /synthetic/);
  }
});
