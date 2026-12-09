'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const os=require('node:os');
const {validatePreflight,resolveEnvironment,main}=require('../scripts/jcn-studio-v2-main-preflight.cjs');
const serverSource=fs.readFileSync(path.resolve(__dirname,'../server.js'),'utf8');
const env={JCN_STUDIO_V2_REVIEW_ENV:'main-local',NODE_ENV:'development',JCN_STUDIO_V2_MAIN_LOCAL_ENABLED:'true',
  JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'true',JCN_STUDIO_V2_WORKFLOW_ENABLED:'false',
  SUPABASE_URL:'https://wxnhqntrydzzwzwrqghk.supabase.co',JCN_STUDIO_V2_MAIN_SUPABASE_URL:'https://wxnhqntrydzzwzwrqghk.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC-PRIVATE-KEY',JWT_SECRET:'SYNTHETIC-PRIVATE-SECRET'};
test('offline main preflight verifies pinned config, guard behavior and loopback without claiming live readiness',()=>{
  const result=validatePreflight({env,serverSource});
  assert.equal(result.configuration_passed,true);assert.equal(result.guard_probe_passed,true);assert.equal(result.network_calls,0);
  assert.equal(result.ready_for_live_mutations,false);assert.equal(result.credential_authenticity_verified,false);
  assert.equal(result.database_schema_verified,false);assert.equal(result.server_started,false);
  assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-PRIVATE/);
});
test('preflight rejects unpinned, enabled, hosted or incomplete environments without revealing values',()=>{
  for(const change of [{SUPABASE_URL:'https://untrusted.invalid/SECRET'},
    {JCN_STUDIO_V2_MAIN_SUPABASE_URL:''},{JCN_STUDIO_V2_MAIN_LOCAL_ENABLED:'false'},
    {JCN_STUDIO_V2_WORKFLOW_ENABLED:'true'},{JCN_STUDIO_V2_WORKFLOW_ENABLED:undefined},
    {NODE_ENV:'production'},{VERCEL:'1'},{JCN_STUDIO_V2_REVIEW_ENV:'staging'},
    {SUPABASE_SERVICE_ROLE_KEY:''},{JWT_SECRET:''}]) {
    assert.throws(()=>validatePreflight({env:{...env,...change},serverSource}),error=>{
      assert.doesNotMatch(error.message,/SYNTHETIC-PRIVATE|untrusted|https:|SECRET/);return true;
    });
  }
});
test('preflight refuses a weakened allowlist, removed guard, or public listener',()=>{
  for(const modified of [serverSource.replace('app.use(jcnMainLocalSafetyGuard);',''),
    serverSource.replace('return deny();','return next();'),
    serverSource.replace('? "127.0.0.1"','? "0.0.0.0"')]) {
    assert.notEqual(modified,serverSource);assert.throws(()=>validatePreflight({env,serverSource:modified}));
  }
});
test('preflight CLI requires explicit file and cannot invoke arbitrary commands',()=>{
  for(const args of [[],['--run'],['--env-file','x','--execute'],['--env-file'],
    ['--env-file','x','--execute','y'],['--env-file','x','--credentials-file','']])assert.throws(()=>main(args,{}));
});

function settings() {
  const {SUPABASE_SERVICE_ROLE_KEY,JWT_SECRET,...local}=env;
  return local;
}
test('isolated config reads only explicit credential fields without copying provider secrets or source workflow flags',()=>{
  const local=settings();const credentials={...env,JCN_STUDIO_V2_WORKFLOW_ENABLED:'true',
    PAYPAL_CLIENT_SECRET:'DO-NOT-COPY',AFTERSHIP_API_KEY:'DO-NOT-COPY',EMAIL_PASSWORD:'DO-NOT-COPY'};
  const inherited={PAYPAL_CLIENT_SECRET:'DO-NOT-COPY'};
  const before={local:structuredClone(local),credentials:structuredClone(credentials),inherited:structuredClone(inherited),process:{...process.env}};
  const resolved=resolveEnvironment({fileEnv:local,credentialEnv:credentials,inherited,envFile:'local.env'});
  assert.equal(resolved.JCN_STUDIO_V2_WORKFLOW_ENABLED,'false');
  assert.equal(resolved.SUPABASE_SERVICE_ROLE_KEY,env.SUPABASE_SERVICE_ROLE_KEY);
  assert.equal(resolved.JWT_SECRET,env.JWT_SECRET);
  assert.doesNotMatch(JSON.stringify(resolved),/DO-NOT-COPY|PAYPAL|AFTERSHIP|EMAIL_PASSWORD/);
  assert.deepEqual(local,before.local);assert.deepEqual(credentials,before.credentials);
  assert.deepEqual(inherited,before.inherited);assert.deepEqual({...process.env},before.process);
});
test('inherited settings and credentials cannot silently override the selected files',()=>{
  for(const key of Object.keys(env)) {
    assert.throws(()=>resolveEnvironment({fileEnv:settings(),credentialEnv:env,
      inherited:{[key]:'PRIVATE-CONFLICT'},envFile:'local.env'}),error=>{
      assert.equal(error.code,'INHERITED_ENVIRONMENT_CONFLICT');
      assert.doesNotMatch(error.message,/PRIVATE-CONFLICT|SYNTHETIC/);return true;
    });
  }
  const identical=resolveEnvironment({fileEnv:settings(),credentialEnv:env,inherited:env,envFile:'local.env'});
  assert.equal(identical.JCN_STUDIO_V2_WORKFLOW_ENABLED,'false');
});
test('isolated preflight rejects wrong credential project, secret-bearing overlays and dotenv source overrides',()=>{
  const base={fileEnv:settings(),credentialEnv:env,envFile:'local.env'};
  for(const change of [
    {credentialEnv:{...env,SUPABASE_URL:'https://other.invalid'}},
    {fileEnv:{...settings(),JWT_SECRET:'NEVER-SAVE'}},
    {fileEnv:{...settings(),PAYPAL_CLIENT_SECRET:'NEVER-SAVE'}},
    {inherited:{JCN_ENV_FILE:'different.env'}},
    {inherited:{DOTENV_CONFIG_PATH:'different.env'}},
    {inherited:{DOTENV_CONFIG_OVERRIDE:'true'}}
  ]) assert.throws(()=>resolveEnvironment({...base,...change}));
  const hosted=resolveEnvironment({...base,inherited:{VERCEL:'1'}});
  assert.throws(()=>validatePreflight({env:hosted,serverSource}),{code:'LOCAL_RUNTIME_REQUIRED'});
});
test('explicit file configuration never fills missing settings or credentials from the parent environment',()=>{
  const incomplete=settings();delete incomplete.JCN_STUDIO_V2_WORKFLOW_ENABLED;
  assert.throws(()=>resolveEnvironment({fileEnv:incomplete,credentialEnv:env,inherited:env,envFile:'local.env'}),
    {code:'INHERITED_ENVIRONMENT_CONFLICT'});
  const missing=resolveEnvironment({fileEnv:settings(),credentialEnv:{SUPABASE_URL:env.SUPABASE_URL},envFile:'local.env'});
  assert.throws(()=>validatePreflight({env:missing,serverSource}),{code:'REQUIRED_CREDENTIAL_MISSING'});
});
test('offline CLI loads the dedicated configuration, leaves source files unchanged and emits no credentials',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jcn-offline-preflight-'));
  const localFile=path.join(dir,'local.env'),credentialFile=path.join(dir,'credentials.env');
  t.after(()=>{for(const file of [localFile,credentialFile])if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir);});
  const localText=Object.entries(settings()).map(([key,value])=>`${key}=${value}`).join('\n');
  const secretText=Object.entries({...env,JCN_STUDIO_V2_WORKFLOW_ENABLED:'true',PAYPAL_CLIENT_SECRET:'PROVIDER-PRIVATE'}).map(([key,value])=>`${key}=${value}`).join('\n');
  fs.writeFileSync(localFile,localText);fs.writeFileSync(credentialFile,secretText);
  const report=main(['--env-file',localFile,'--credentials-file',credentialFile],{});
  assert.equal(report.configuration_passed,true);assert.equal(report.separate_credential_source,true);
  assert.equal(report.inherited_conflicts_rejected,true);assert.equal(report.network_calls,0);
  assert.equal(report.effective_settings.JCN_STUDIO_V2_WORKFLOW_ENABLED,'false');
  assert.equal(report.process_environment_modified,false);
  assert.doesNotMatch(JSON.stringify(report),/SYNTHETIC-PRIVATE|PROVIDER-PRIVATE|SUPABASE_SERVICE_ROLE_KEY|JWT_SECRET/);
  assert.equal(fs.readFileSync(localFile,'utf8'),localText);assert.equal(fs.readFileSync(credentialFile,'utf8'),secretText);
  assert.throws(()=>main(['--env-file',localFile],{}),{code:'REQUIRED_CREDENTIAL_MISSING'});
  assert.throws(()=>main(['--env-file',localFile,'--credentials-file',localFile],{}),{code:'SEPARATE_CONFIG_REQUIRED'});
});
test('manual upload and manifest scripts refuse automated discovery before reading any credential file or making network calls',async()=>{
  for(const file of ['jcn-studio-v2-staging-artwork-test.cjs','jcn-studio-v2-staging-manifest-test.cjs']) {
    const source=fs.readFileSync(path.resolve(__dirname,'../scripts',file),'utf8');let reads=0,network=0;const messages=[];
    const process={env:{NODE_TEST_CONTEXT:'child-v8'},exitCode:0};
    vm.runInNewContext(source,{__dirname:__dirname,process,console:{error:(...v)=>messages.push(v),log(){}},
      fetch(){network++;throw Error('Network forbidden');},require(name){
        if(name==='node:fs')return {readFileSync(){reads++;throw Error('Credential read forbidden');}};
        if(name==='dotenv')return {parse(){throw Error('Credential parse forbidden');}};
        if(name.includes('png-validator'))return {};
        return require(name);
      }});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(process.exitCode,1);assert.equal(reads,0);assert.equal(network,0);assert.equal(messages.length,1);
  }
});
