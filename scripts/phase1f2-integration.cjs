'use strict';

// Prepared real PostgreSQL tests. Importing does nothing; the approved runner invokes them.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {openSession, evidence, guard} = require('./phase1f2-local-db.cjs');
const lit = value => "'" + String(value).replace(/'/g, "''") + "'";
const json = value => lit(JSON.stringify(value)) + '::jsonb';
const uuidArray = values => 'ARRAY[' + values.map(lit).join(',') + ']::uuid[]';
const textArray = values => 'ARRAY[' + values.map(lit).join(',') + ']::text[]';
const M = 'public.jcn_studio_v2_artwork_manifests';
const K = 'public.jcn_studio_v2_review_keys';
const R = 'public.graphic_design_requests';
const names = ['manifest', 'retry', 'conflict', 'ownership', 'rollback', 'sameRace', 'conflictRace', 'access'];
function validateContext(ctx) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!ctx || ![ctx.id, ctx.owner, ctx.other].every(value => uuid.test(value)) ||
      ctx.marker !== 'JCN_PHASE1F2_' + ctx.id || !ctx.cases ||
      Object.keys(ctx.cases).sort().join(',') !== [...names].sort().join(',')) throw new Error('Invalid synthetic scope');
  const ids = [ctx.id, ctx.owner, ctx.other];
  for (const c of Object.values(ctx.cases)) {
    if (!uuid.test(c.draft) || !uuid.test(c.objectId) || c.revision !== 7 ||
        c.path !== `${ctx.owner}/${c.draft}/7/artwork.png`) throw new Error('Invalid synthetic scope');
    ids.push(c.draft, c.objectId);
  }
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate synthetic identifiers');
}

function makeContext() {
  const id = randomUUID(), owner = randomUUID(), other = randomUUID();
  const marker = 'JCN_PHASE1F2_' + id;
  const cases = Object.fromEntries(names.map(name => {
    const draft = randomUUID(), objectId = randomUUID(), revision = 7;
    const path = `${owner}/${draft}/${revision}/artwork.png`;
    const assets = [{path, sha256: 'a'.repeat(64)}];
    const payload = {user_id: owner, status: 'Submitted', revision: 0, apparel_type: 'T-Shirt',
      apparel_size: 'M', apparel_color: 'Black', design_notes: marker,
      customer_name: 'UNTRUSTED INPUT', customer_email: 'untrusted@example.invalid',
      design_data: {source: 'studio-v2', local_draft: {id: draft, revision},
        variants: [{size: 'M', color: 'Black', quantity: 1}], prints: [], artwork_paths: [path]}};
    return [name, {draft, objectId, revision, path, assets, payload}];
  }));
  return {id, owner, other, marker, cases};
}
function commit(ctx, c, assets = c.assets) {
  return `SELECT public.jcn_studio_v2_manifest_commit_v1(${lit(ctx.owner)},${lit(c.draft)},${c.revision},${json(assets)});`;
}
function submit(ctx, c, payload = c.payload, owner = ctx.owner) {
  return `SELECT public.jcn_studio_v2_review_submit_once_v1(${lit(owner)},${lit(c.draft)},${c.revision},${json(payload)});`;
}
function lookup(ctx, c, owner = ctx.owner) {
  return `SELECT public.jcn_studio_v2_manifest_read_v1(${lit(owner)},${lit(c.draft)},${c.revision});`;
}
function seedSQL(ctx) {
  validateContext(ctx);
  const cases = Object.values(ctx.cases);
  return `BEGIN;
    INSERT INTO public.customer_users(id,full_name,email,status) VALUES
      (${lit(ctx.owner)},${lit(ctx.marker)},${lit(ctx.owner + '@phase1f2.invalid')},'active'),
      (${lit(ctx.other)},${lit(ctx.marker)},${lit(ctx.other + '@phase1f2.invalid')},'active');
    INSERT INTO storage.objects(id,bucket_id,name) VALUES ${cases.map(c =>
      `(${lit(c.objectId)},'jcn-design-previews',${lit(c.path)})`).join(',')};
    COMMIT;`;
}
function scope(ctx) {
  validateContext(ctx);
  const cases = Object.values(ctx.cases);
  return {drafts: uuidArray(cases.map(c => c.draft)), objectIds: uuidArray(cases.map(c => c.objectId)),
    customers: uuidArray([ctx.owner, ctx.other]), paths: textArray(cases.map(c => c.path))};
}
function countsSQL(ctx, draft) {
  const s = scope(ctx), drafts = draft ? uuidArray([draft]) : s.drafts;
  return `SELECT jsonb_build_object('counts',jsonb_build_object(
    'manifests',(SELECT count(*) FROM ${M} WHERE customer_id=${lit(ctx.owner)} AND draft_id=ANY(${drafts})),
    'keys',(SELECT count(*) FROM ${K} WHERE customer_id=${lit(ctx.owner)} AND draft_id=ANY(${drafts})),
    'requests',(SELECT count(*) FROM ${R} WHERE user_id=${lit(ctx.owner)} AND design_data->'local_draft'->>'id'=ANY(${drafts}::text[]))));`;
}
function persistenceSQL(ctx, c) {
  return `RESET ROLE;
    SELECT jsonb_build_object('record',jsonb_build_object('id',r.id,'user_id',r.user_id,
      'status',r.status,'revision',r.revision,'draft_revision',r.design_data->'local_draft'->'revision',
      'customer_name',r.customer_name,'customer_email',r.customer_email,
      'snapshot',k.payload_snapshot)) FROM ${K} k JOIN ${R} r ON r.id=k.request_id
      WHERE k.customer_id=${lit(ctx.owner)} AND k.draft_id=${lit(c.draft)} AND k.draft_revision=${c.revision};`;
}
function cleanupSQL(ctx) {
  const s = scope(ctx);
  const ownedRequest = `user_id=${lit(ctx.owner)} AND design_notes IN (${lit(ctx.marker)},${lit(ctx.marker + '/conflict')})
    AND design_data->>'source'='studio-v2' AND design_data->'local_draft'->>'id'=ANY(${s.drafts}::text[])`;
  return `BEGIN;
    -- Fail before deleting if ownership markers or relationships changed unexpectedly.
    DO $cleanup$ DECLARE owned_requests uuid[]; BEGIN
      IF (SELECT count(*) FROM public.customer_users WHERE id=ANY(${s.customers})
        AND full_name=${lit(ctx.marker)} AND email=id::text || '@phase1f2.invalid') <> 2 THEN
        RAISE EXCEPTION 'Cleanup customer ownership mismatch'; END IF;
      IF (SELECT count(*) FROM storage.objects WHERE id=ANY(${s.objectIds})
        AND bucket_id='jcn-design-previews' AND name=ANY(${s.paths})) <> ${Object.values(ctx.cases).length} THEN
        RAISE EXCEPTION 'Cleanup storage ownership mismatch'; END IF;
      SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO owned_requests FROM ${R} WHERE ${ownedRequest};
      IF EXISTS(SELECT 1 FROM ${R} WHERE user_id=ANY(${s.customers}) AND NOT (id=ANY(owned_requests)))
        OR EXISTS(SELECT 1 FROM ${M} WHERE customer_id=ANY(${s.customers})
          AND (customer_id<>${lit(ctx.owner)} OR NOT (draft_id=ANY(${s.drafts}))))
        OR EXISTS(SELECT 1 FROM ${K} WHERE customer_id=ANY(${s.customers})
          AND (customer_id<>${lit(ctx.owner)} OR NOT (draft_id=ANY(${s.drafts})))) THEN
        RAISE EXCEPTION 'Unexpected synthetic-customer records; preserve for review'; END IF;
      IF EXISTS(SELECT 1 FROM ${K} WHERE customer_id=${lit(ctx.owner)} AND draft_id=ANY(${s.drafts})
        AND NOT (request_id=ANY(owned_requests))) THEN RAISE EXCEPTION 'Cleanup foreign request reference'; END IF;
      DELETE FROM ${K} WHERE customer_id=${lit(ctx.owner)} AND draft_id=ANY(${s.drafts});
      DELETE FROM ${R} WHERE id=ANY(owned_requests) AND ${ownedRequest};
      DELETE FROM ${M} WHERE customer_id=${lit(ctx.owner)} AND draft_id=ANY(${s.drafts});
      DELETE FROM storage.objects WHERE id=ANY(${s.objectIds}) AND bucket_id='jcn-design-previews' AND name=ANY(${s.paths});
      DELETE FROM public.customer_users WHERE id=ANY(${s.customers}) AND full_name=${lit(ctx.marker)}
        AND email=id::text || '@phase1f2.invalid';
    END $cleanup$;
    COMMIT;`;
}
function cleanupCountsSQL(ctx) {
  const s = scope(ctx);
  return countsSQL(ctx) + `SELECT jsonb_build_object('seed_remaining',
    (SELECT count(*) FROM public.customer_users WHERE id=ANY(${s.customers})) +
    (SELECT count(*) FROM storage.objects WHERE id=ANY(${s.objectIds}) OR name=ANY(${s.paths})));`;
}
async function assertEmpty(client, ctx, draft) {
  const rows = await client.run(countsSQL(ctx, draft), {readonly: true});
  assert.deepEqual(rows[0].counts, {manifests: 0, keys: 0, requests: 0});
}
async function expectRollback(client, ctx, c, sql, state = 'P0001') {
  await client.expectFailure(`BEGIN; SET LOCAL ROLE service_role; ${sql}`, state);
  await assertEmpty(client, ctx, c.draft);
}

async function concurrency(client, ctx, c, conflicting) {
  // Commit only the manifest here; requests are made by two distinct sessions.
  await client.run(`BEGIN; SET LOCAL ROLE service_role; ${commit(ctx, c)} COMMIT;`);
  const suffix = randomUUID().slice(0, 8);
  const first = openSession({app: 'jcn_phase1f2_first_' + suffix});
  let second, firstResult, secondResult;
  try {
    first.write(`BEGIN; SET LOCAL ROLE service_role; ${submit(ctx, c)} RESET ROLE;
      SELECT jsonb_build_object('ready',pg_backend_pid());`);
    const ready = await first.waitFor(row => Number.isInteger(row.ready));
    const secondApp = 'jcn_phase1f2_second_' + suffix;
    second = openSession({app: secondApp});
    const payload = conflicting ? {...c.payload, design_notes: ctx.marker + '/conflict'} : c.payload;
    second.end(`BEGIN; SET LOCAL ROLE service_role; ${submit(ctx, c, payload)} COMMIT;`);
    let blocked = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await client.run(`SELECT jsonb_build_object('blocked',EXISTS(
        SELECT 1 FROM pg_stat_activity WHERE datname='jcn_studio_v2_test'
        AND application_name=${lit(secondApp)} AND wait_event_type='Lock'
        AND ${Number(ready.ready)}=ANY(pg_blocking_pids(pid))));`, {readonly: true});
      if (rows[0].blocked) { blocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(blocked, true, 'Real lock contention was not observed');
    first.end('COMMIT;');
    [firstResult, secondResult] = await Promise.all([first.done, second.done]);
    assert.equal(firstResult.code, 0);
    if (conflicting) {
      assert.equal(secondResult.code, 3);
      assert.match(secondResult.stderr, /ERROR:\s+P0001\b/);
    } else {
      assert.equal(secondResult.code, 0);
      assert.equal(first.rows().find(row => row.id)?.id, second.rows().find(row => row.id)?.id);
    }
    const rows = await client.run(persistenceSQL(ctx, c) + countsSQL(ctx, c.draft), {readonly: true});
    assert.deepEqual(rows.find(row => row.counts).counts, {manifests: 1, keys: 1, requests: 1});
    assert.deepEqual(rows.find(row => row.record).record.snapshot, c.payload);
  } finally {
    // Wait for both sessions to close before outer cleanup can begin.
    first.abort(); if (second) second.abort();
    await Promise.all([first.done, ...(second ? [second.done] : [])]);
  }
}

async function runIntegration(client) {
  const ctx = makeContext(), results = [];
  let seeded = false, failure;
  const save = status => evidence(`phase1f2_integration_${ctx.id}.json`, {status, target: '127.0.0.1:5432/jcn_studio_v2_test',
    runId: ctx.id, syntheticIds: ctx, results, phaseComplete: status === 'PASS'});
  const test = async (name, body) => {
    try { await body(); results.push({name, status: 'PASS'}); }
    catch (error) { results.push({name, status: 'FAIL', error: error.message}); throw error; }
    save('RUNNING');
  };
  save('PREPARED');
  try {
    await client.verify();
    await test('live_guard_rejects_invalid_metadata_before_sentinel', async () => {
      // Always connect to the real fixed local target. Substitute metadata expressions
      // only inside a second copy of the reviewed guard; never try a remote endpoint.
      for (const [expression, replacement] of [
        ['current_database()', "'invalid_database'::name"],
        ['current_database()', 'NULL::name'],
        ['inet_server_addr()', "'192.0.2.1'::inet"],
        ['inet_server_addr()', 'NULL::inet'],
        ['inet_server_port()', '6543'],
        ['inet_server_port()', 'NULL::integer'],
        ['session_user', 'NULL::name'],
        ['current_user', "'unexpected_role'::name"],
        ["current_setting('server_version_num', true)::integer", 'NULL::integer']
      ]) {
        const source = guard(); assert.ok(source.includes(expression));
        const error = await client.expectFailure(source.replace(expression, replacement) +
          "\nSELECT jsonb_build_object('unexpected_after_guard',true);", 'P0001', {readonly: true});
        assert.doesNotMatch(error.stdout, /unexpected_after_guard/);
      }
    });
    await test('catalog_RLS_PUBLIC_and_function_privileges', () => client.run(
      '\\ir sql/phase1f2/preflight.sql\n\\ir sql/phase1f2/verify-catalog.sql', {readonly: true}));
    // Collision checks precede ALL synthetic writes. Strict INSERTs (no upsert) also reject collisions.
    await assertEmpty(client, ctx);
    const seedCounts = await client.run(cleanupCountsSQL(ctx), {readonly: true});
    assert.equal(seedCounts.find(row => 'seed_remaining' in row).seed_remaining, 0);
    await client.run(seedSQL(ctx)); seeded = true;
    await test('manifest_create_identical_retry_and_owner_scoped_lookup', async () => {
      const c = ctx.cases.manifest;
      const rows = await client.run(`BEGIN; SET LOCAL ROLE service_role;
        ${commit(ctx, c)} ${commit(ctx, c)} ${lookup(ctx, c)} ${lookup(ctx, c, ctx.other)} ROLLBACK;`);
      assert.deepEqual(rows, [{committed: true}, {committed: true}, {found: true, assets: c.assets}, {found: false, assets: null}]);
      await assertEmpty(client, ctx, c.draft);
    });
    await test('immutable_manifest_conflict', async () => {
      const c = ctx.cases.manifest;
      const changed = [{...c.assets[0], sha256: 'b'.repeat(64)}];
      // Catch only expected conflict in a SQL subtransaction, then prove original survived unchanged.
      const rows = await client.run(`BEGIN; SET LOCAL ROLE service_role; ${commit(ctx, c)}
        DO $test$ BEGIN
          BEGIN ${commit(ctx, c, changed).replace('SELECT ', 'PERFORM ')}
            RAISE EXCEPTION USING ERRCODE='XX000', MESSAGE='Conflict unexpectedly accepted';
          EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
        END $test$; ${lookup(ctx, c)} ROLLBACK;`);
      assert.deepEqual(rows.at(-1).assets, c.assets);
    });
    await test('identical_review_retry_status_and_revision', async () => {
      const c = ctx.cases.retry;
      const rows = await client.run(`BEGIN; SET LOCAL ROLE service_role; ${commit(ctx, c)}
        ${submit(ctx, c)} ${submit(ctx, c)} ${persistenceSQL(ctx, c)} ROLLBACK;`);
      assert.equal(rows[1].id, rows[2].id);
      const record = rows.find(row => row.record).record;
      assert.equal(record.user_id, ctx.owner); assert.equal(record.status, 'Submitted');
      assert.equal(record.revision, 0); assert.equal(record.draft_revision, c.revision);
      assert.equal(record.customer_name, ctx.marker); assert.equal(record.customer_email, ctx.owner + '@phase1f2.invalid');
      assert.deepEqual(record.snapshot, c.payload);
      await assertEmpty(client, ctx, c.draft);
    });
    await test('conflicting_review_retry_rejected_and_original_preserved', async () => {
      const c = ctx.cases.conflict;
      const rows = await client.run(`BEGIN; SET LOCAL ROLE service_role; ${commit(ctx, c)} ${submit(ctx, c)}
        DO $test$ BEGIN
          BEGIN ${submit(ctx, c, {...c.payload, design_notes: ctx.marker + '/conflict'}).replace('SELECT ', 'PERFORM ')}
            RAISE EXCEPTION USING ERRCODE='XX000', MESSAGE='Conflict unexpectedly accepted';
          EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
        END $test$; ${persistenceSQL(ctx, c)} ROLLBACK;`);
      assert.deepEqual(rows.find(row => row.record).record.snapshot, c.payload);
    });
    await test('customer_payload_ownership_rejected', async () => {
      const c = ctx.cases.ownership;
      await expectRollback(client, ctx, c, commit(ctx, c) + submit(ctx, c, c.payload, ctx.other));
      await expectRollback(client, ctx, c, commit(ctx, c) + submit(ctx, c, {...c.payload, user_id: ctx.other}, ctx.other));
      await expectRollback(client, ctx, c, commit(ctx, c, [{...c.assets[0], path: `${ctx.other}/${c.draft}/7/artwork.png`}]));
    });
    await test('inactive_customer_and_forged_approval_rejected', async () => {
      const c = ctx.cases.ownership;
      await client.expectFailure(`BEGIN; UPDATE public.customer_users SET status='inactive'
        WHERE id=${lit(ctx.owner)} AND full_name=${lit(ctx.marker)};
        SET LOCAL ROLE service_role; ${commit(ctx, c)} ${submit(ctx, c)}`, 'P0001');
      await assertEmpty(client, ctx, c.draft);
      await expectRollback(client, ctx, c, commit(ctx, c) + submit(ctx, c, {...c.payload, approved: true}));
    });
    await test('unauthorized_roles_all_RPC_and_table_access', async () => {
      const c = ctx.cases.access;
      for (const role of ['anon', 'authenticated']) {
        for (const sql of [commit(ctx, c), lookup(ctx, c), submit(ctx, c),
          `SELECT count(*) FROM ${M};`, `SELECT count(*) FROM ${K};`,
          `INSERT INTO ${M}(customer_id,draft_id,draft_revision,assets) VALUES(${lit(ctx.owner)},${lit(c.draft)},7,${json(c.assets)});`,
          `INSERT INTO ${K}(customer_id,draft_id,draft_revision,request_id,payload_snapshot) VALUES(${lit(ctx.owner)},${lit(c.draft)},7,${lit(randomUUID())},${json(c.payload)});`,
          `UPDATE ${M} SET assets='[]'::jsonb WHERE customer_id=${lit(ctx.owner)};`,
          `DELETE FROM ${M} WHERE customer_id=${lit(ctx.owner)};`,
          `UPDATE ${K} SET payload_snapshot='{}'::jsonb WHERE customer_id=${lit(ctx.owner)};`,
          `DELETE FROM ${K} WHERE customer_id=${lit(ctx.owner)};`]) {
          await client.expectFailure(`BEGIN; SET LOCAL ROLE ${role}; ${sql}`, '42501');
        }
      }
    });
    await test('service_role_RPC_allowed_direct_RLS_and_mutation_denied', async () => {
      const c = ctx.cases.access;
      const rows = await client.run(`BEGIN; SET LOCAL ROLE service_role; ${commit(ctx, c)} ${submit(ctx, c)}
        SELECT jsonb_build_object('visible',(SELECT count(*) FROM ${M})+(SELECT count(*) FROM ${K})); ROLLBACK;`);
      assert.equal(rows.at(-1).visible, 0);
      for (const sql of [
        `INSERT INTO ${M}(customer_id,draft_id,draft_revision,assets) VALUES(${lit(ctx.owner)},${lit(c.draft)},7,${json(c.assets)});`,
        `INSERT INTO ${K}(customer_id,draft_id,draft_revision,request_id,payload_snapshot) VALUES(${lit(ctx.owner)},${lit(c.draft)},7,${lit(randomUUID())},${json(c.payload)});`,
        `UPDATE ${M} SET assets='[]'::jsonb WHERE customer_id=${lit(ctx.owner)};`,
        `DELETE FROM ${M} WHERE customer_id=${lit(ctx.owner)};`,
        `UPDATE ${K} SET payload_snapshot='{}'::jsonb WHERE customer_id=${lit(ctx.owner)};`,
        `DELETE FROM ${K} WHERE customer_id=${lit(ctx.owner)};`]) {
        await client.expectFailure(`BEGIN; SET LOCAL ROLE service_role; ${sql}`, '42501');
      }
    });
    await test('transaction_failure_rolls_back_manifest_key_and_request', async () => {
      const c = ctx.cases.rollback;
      await expectRollback(client, ctx, c, commit(ctx, c) + submit(ctx, c) + 'SELECT 1/0;', '22012');
    });
    await test('deferred_FK_failure_leaves_no_orphan_key', async () => {
      const c = ctx.cases.rollback;
      await client.expectFailure(`BEGIN;
        INSERT INTO ${K}(customer_id,draft_id,draft_revision,request_id,payload_snapshot)
        VALUES(${lit(ctx.owner)},${lit(c.draft)},7,${lit(randomUUID())},${json(c.payload)}); COMMIT;`, '23503');
      await assertEmpty(client, ctx, c.draft);
    });
    await test('concurrent_identical_submission_one_request', () => concurrency(client, ctx, ctx.cases.sameRace, false));
    await test('concurrent_conflicting_submission_one_winner', () => concurrency(client, ctx, ctx.cases.conflictRace, true));
  } catch (error) {
    failure = error;
    results.push({name: 'run', status: 'FAIL', error: error.message});
  } finally {
    if (seeded) {
      try {
        await test('scoped_cleanup_and_readonly_verification', async () => {
          // Recheck side-effect hazards before deleting, then validate ownership inside the transaction.
          await client.run('\\ir sql/phase1f2/verify-catalog.sql', {readonly: true});
          await client.run(cleanupSQL(ctx));
          const rows = await client.run(cleanupCountsSQL(ctx), {readonly: true});
          assert.deepEqual(rows.find(row => row.counts).counts, {manifests: 0, keys: 0, requests: 0});
          assert.equal(rows.find(row => 'seed_remaining' in row).seed_remaining, 0);
        });
      } catch (error) { failure = error; }
    } else if (failure) {
      results.push({name: 'cleanup', status: 'NOT_ATTEMPTED', reason: 'Seed commit not confirmed; inspect recorded IDs before recovery'});
    }
    save(failure ? 'FAIL' : 'PASS');
  }
  if (failure) throw failure;
}
module.exports = {makeContext, validateContext, seedSQL, cleanupSQL, cleanupCountsSQL, commit, submit, scope, runIntegration};
