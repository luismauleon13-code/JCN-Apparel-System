'use strict';

// Fixed local transport shared by migration, read-only inspection and runtime tests.
// Importing this module never opens a connection. No dotenv/Supabase SDK is used.
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const PSQL = 'C:\\Program Files\\PostgreSQL\\19\\bin\\psql.exe';
const TARGET = Object.freeze({host: '127.0.0.1', port: 5432, database: 'jcn_studio_v2_test',
  session_user: 'postgres', current_user: 'postgres'});
const CANDIDATE = 'sql/jcn_studio_v2_phase1f1_COMPLETE_CANDIDATE.sql';
const HASH = '5468172fb21f0bf97eef2dcf311151e9485c48c44a7952244e9ab668674b939a';
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^\uFEFF/, '');
const guard = () => read('sql/phase1f2/local-guard.sql');
const IDENTITY = `SELECT jsonb_build_object('identity',jsonb_build_object(
  'host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),
  'session_user',session_user,'current_user',current_user,
  'version',current_setting('server_version_num')::integer));`;

function assertIdentity(identity) {
  if (!identity || Object.entries(TARGET).some(([k, v]) => identity[k] !== v) ||
      !Number.isInteger(identity.version) || identity.version < 190000 || identity.version >= 200000) {
    throw new Error('PHASE1F2_WRONG_TARGET');
  }
}
function environment(source = process.env, app = 'jcn_phase1f2', readonly = false) {
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => !/^PG/i.test(key)));
  const pass = Object.entries(source).find(([key]) => key.toUpperCase() === 'PGPASSFILE');
  if (pass) {
    // Resolve links so a file inside the workspace cannot masquerade as external.
    const resolved = fs.realpathSync(pass[1]);
    const workspace = path.dirname(ROOT).toLowerCase();
    if (resolved.toLowerCase() === workspace || resolved.toLowerCase().startsWith(workspace + path.sep)) {
      throw new Error('Password file must be outside the workspace');
    }
    env.PGPASSFILE = resolved;
  }
  env.PGCONNECT_TIMEOUT = '3';
  env.PGAPPNAME = app;
  env.PGOPTIONS = `-c default_transaction_read_only=${readonly ? 'on' : 'off'}`;
  return env;
}
function connectionArgs() {
  return ['-X', '-w', '-h', TARGET.host, '-p', String(TARGET.port), '-U', TARGET.session_user,
    '-d', TARGET.database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-q', '-A', '-t', '-f', '-'];
}
function parseRows(output) {
  return output.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}
function sqlFailure(result) {
  const state = /(?:ERROR|FATAL):\s+([0-9A-Z]{5})\b/.exec(result.stderr || '')?.[1];
  const error = new Error(`Local psql failed (exit ${result.code}, SQLSTATE ${state || 'unavailable'})`);
  error.sqlstate = state; error.exitCode = result.code;
  // Available only to assertions; evidence stores error.message, never raw server output.
  error.stdout = result.stdout;
  return error;
}

// Each process receives the SQL identity guard before any caller-supplied SQL.
// openSession is used only by the reviewed harness; the CLI accepts no SQL/URL/file arguments.
function openSession({app = 'jcn_phase1f2', readonly = false} = {}) {
  const child = spawn(PSQL, connectionArgs(), {cwd: ROOT, env: environment(process.env, app, readonly),
    windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']});
  let stdout = '', stderr = '', closed = false, ended = false;
  child.stdout.on('data', b => { stdout += b.toString(); });
  child.stderr.on('data', b => { stderr += b.toString(); });
  child.stdin.on('error', () => {}); // process result carries errors; avoid uncaught EPIPE
  const timeout = setTimeout(() => child.kill(), 30000);
  const done = new Promise(resolve => {
    child.on('error', () => { stderr = 'PROCESS_START_FAILED'; });
    child.on('close', code => { closed = true; clearTimeout(timeout); resolve({code, stdout, stderr}); });
  });
  child.stdin.write(guard() + '\n');
  return {
    done,
    write(sql) { if (closed || ended) throw new Error('Session is closed'); child.stdin.write(sql + '\n'); },
    end(sql = '') { if (!ended && !closed) { ended = true; child.stdin.end(sql + '\n'); } },
    abort() { if (!closed) child.kill(); },
    rows() { return parseRows(stdout); },
    async waitFor(predicate, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        // stdout may end in a partial line while a query result is arriving.
        const lines = stdout.slice(0, stdout.lastIndexOf('\n') + 1);
        const match = parseRows(lines).find(predicate);
        if (match) return match;
        if (closed) throw sqlFailure(await done);
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error('Timed out waiting for concurrent session marker');
    }
  };
}
async function transport(sql, options = {}) {
  const session = openSession(options);
  session.end(sql);
  return session.done;
}
function makeClient(send = transport) {
  return {
    async run(sql, options = {}) {
      const result = await send(sql, options);
      if (result.code !== 0) throw sqlFailure(result);
      return parseRows(result.stdout);
    },
    async verify() {
      const rows = await this.run(IDENTITY, {readonly: true});
      assertIdentity(rows.find(row => row.identity)?.identity);
    },
    async expectFailure(sql, state, options = {}) {
      try { await this.run(sql, options); } catch (error) {
        if (error.exitCode === 3 && error.sqlstate === state) return error;
        throw error;
      }
      throw new Error(`Expected SQLSTATE ${state}, but statement succeeded`);
    }
  };
}
function verifyWorkspace() {
  const branch = spawnSync('git', ['branch', '--show-current'], {cwd: ROOT, encoding: 'utf8', windowsHide: true});
  if (branch.status !== 0 || branch.stdout.trim() !== 'feature/manual-studio-v2-integration') throw new Error('Wrong branch');
  if (createHash('sha256').update(fs.readFileSync(path.join(ROOT, CANDIDATE))).digest('hex') !== HASH) {
    throw new Error('Candidate changed; repeat review');
  }
}
// This seam permits negative tests with an in-memory transport, never a database.
async function applyReviewed(client) {
  await client.verify();
  return client.run('\\ir sql/phase1f2/apply-approved.sql');
}
function evidence(name, value) {
  fs.mkdirSync(path.join(ROOT, 'test-results'), {recursive: true});
  fs.writeFileSync(path.join(ROOT, 'test-results', name), JSON.stringify(value, null, 2) + '\n');
}
async function main(argv = process.argv.slice(2)) {
  const valid = [['apply', '--approved'], ['apply', '--approved', '--test'], ['test', '--approved']];
  if (!valid.some(args => JSON.stringify(args) === JSON.stringify(argv))) {
    throw new Error('Separate explicit approval required. Allowed: apply --approved [--test], test --approved');
  }
  verifyWorkspace();
  const client = makeClient();
  if (argv[0] === 'apply') {
    try {
      const rows = await applyReviewed(client);
      evidence('phase1f2_migration_catalog.json', {status: 'PASS_MIGRATION_AND_CATALOG',
        target: TARGET, candidateSha256: HASH, rows, runtimeTests: 'NOT_YET_RUN'});
    } catch (error) {
      evidence('phase1f2_migration_catalog.json', {status: 'FAIL', error: error.message,
        migrationState: 'INSPECT_BEFORE_RETRY', runtimeTests: 'NOT_RUN'});
      throw error;
    }
  }
  if (argv[0] === 'test' || argv.includes('--test')) {
    await client.verify();
    await require('./phase1f2-integration.cjs').runIntegration(client);
  }
}
module.exports = {ROOT, PSQL, TARGET, HASH, CANDIDATE, IDENTITY, read, guard, assertIdentity,
  environment, connectionArgs, parseRows, makeClient, openSession, applyReviewed, verifyWorkspace, evidence, main};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
