'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {makeAtomicStore, AtomicStoreError} = require('../backend/repositories/jcn-studio-v2-atomic-store');
const CUSTOMER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DRAFT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REQUEST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const env = {JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'true',JCN_STUDIO_V2_REVIEW_ENV:'staging',NODE_ENV:'test'};
const asset = {path:`${CUSTOMER}/${DRAFT}/1/art-good.png`,sha256:'a'.repeat(64)};
const payload = {user_id:CUSTOMER,status:'Submitted',revision:0,design_data:{source:'studio-v2',local_draft:{id:DRAFT,revision:1}}};

function fixture(returned) {
  const calls=[];
  const supabase={async rpc(name,args){calls.push({name,args});return {data:returned,error:null};}};
  return {store:makeAtomicStore({supabase,env}),calls};
}

test('fails closed unless explicit staging flags are both enabled', async()=>{
  for(const invalid of [{}, {...env,JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'false'}, {...env,NODE_ENV:'production'}, {...env,VERCEL_ENV:'preview'}]) {
    let calls=0;
    const store=makeAtomicStore({supabase:{rpc(){calls++;return {data:{committed:true}};}},env:invalid});
    await assert.rejects(store.manifestStore.saveIfAbsent({customerId:CUSTOMER,draftId:DRAFT,revision:1,assets:[asset]}),AtomicStoreError);
    assert.equal(calls,0);
  }
});

test('commits only an owner-prefixed validated manifest using staging RPC', async()=>{
  const {store,calls}=fixture({committed:true});
  assert.deepEqual(await store.manifestStore.saveIfAbsent({customerId:CUSTOMER,draftId:DRAFT,revision:1,assets:[asset]}),{committed:true});
  assert.equal(calls[0].name,'jcn_studio_v2_manifest_commit_v1');
  assert.deepEqual(calls[0].args.p_assets,[asset]);
});

test('rejects unsafe paths, wrong identity and duplicate artwork without RPC', async()=>{
  const {store,calls}=fixture({committed:true});
  for(const assets of [[{...asset,path:'../bad.png'}],[asset,asset],[{...asset,sha256:'bad'}]]){
    await assert.rejects(store.manifestStore.saveIfAbsent({customerId:CUSTOMER,draftId:DRAFT,revision:1,assets}),AtomicStoreError);
  }
  assert.equal(calls.length,0);
});

test('reads manifest only through trusted staging RPC', async()=>{
  const {store,calls}=fixture({found:true,assets:[asset]});
  assert.deepEqual(await store.manifestStore.lookupManifest({customerId:CUSTOMER,draftId:DRAFT,revision:1}),{
    customerId:CUSTOMER,draftId:DRAFT,revision:1,assets:[asset]
  });
  assert.equal(calls[0].name,'jcn_studio_v2_manifest_read_v1');
});

test('preserves fail-closed behavior on missing or rejected RPC response', async()=>{
  const store=makeAtomicStore({supabase:{rpc:async()=>({error:{message:'denied'},data:null})},env});
  await assert.rejects(store.manifestStore.lookupManifest({customerId:CUSTOMER,draftId:DRAFT,revision:1}),AtomicStoreError);
  await assert.rejects(store.persistOnce({customerId:CUSTOMER,draftId:DRAFT,draftRevision:1,payload}),AtomicStoreError);
});

test('submits confirmed record through idempotent staging RPC', async()=>{
  const {store,calls}=fixture({id:REQUEST,user_id:CUSTOMER,status:'Submitted'});
  assert.deepEqual(await store.persistOnce({customerId:CUSTOMER,draftId:DRAFT,draftRevision:1,payload}),{
    id:REQUEST,user_id:CUSTOMER,status:'Submitted'
  });
  assert.equal(calls[0].name,'jcn_studio_v2_review_submit_once_v1');
  assert.equal(calls[0].args.p_draft_revision,1);
});

test('rejects forged approval and incorrect owner before RPC', async()=>{
  const {store,calls}=fixture({id:REQUEST,user_id:CUSTOMER,status:'Submitted'});
  await assert.rejects(store.persistOnce({customerId:CUSTOMER,draftId:DRAFT,draftRevision:1,payload:{...payload,status:'Finalized'}}),AtomicStoreError);
  await assert.rejects(store.persistOnce({customerId:DRAFT,draftId:DRAFT,draftRevision:1,payload}),AtomicStoreError);
  assert.equal(calls.length,0);
});

test('SQL migration has unique revision keys, restricted execution, and no checkout/payment writes',()=>{
  const sql=fs.readFileSync(path.join(__dirname,'../sql/phase1f_staging_only.sql'),'utf8');
  assert.match(sql,/PRIMARY KEY \(customer_id, draft_id, draft_revision\)/);
  assert.match(sql,/ON CONFLICT DO NOTHING/);
  assert.match(sql,/REFERENCES public\.graphic_design_requests\(id\)/);
  assert.match(sql,/REVOKE ALL ON FUNCTION .* FROM PUBLIC, anon, authenticated/);
  assert.match(sql,/TO service_role/);
  assert.doesNotMatch(sql,/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+public\.(?:orders|payments|customer_users)\b/i);
});
