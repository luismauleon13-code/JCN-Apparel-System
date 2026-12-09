const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const core=require('../customer/js/jcn-studio-v2-draft-store');

function setup({fail=false}={}){
  const elements=new Map(), notices=[], saves=[];let current, restored;
  const get=id=>{
    if(!elements.has(id))elements.set(id,{dataset:{},listeners:{},textContent:'',
      addEventListener(name,fn){this.listeners[name]=fn;},setAttribute(){},removeAttribute(){},close(){},
      replaceChildren(){},get parentElement(){return this;}});
    return elements.get(id);
  };
  const design={productId:'fixture-tee',garmentName:'Fixture',variants:[],
    layers:{front:[{id:1,kind:'image',assetId:'asset',x:42.25,y:31.75,scale:127.5,rotate:26,hidden:true}],back:[]}};
  const assets=new Map([['asset',new Blob(['fixture'])]]);
  const store={last:async()=>null,activate:async()=>{},read:async()=>current,
    save:async(id,revision,value,media,name,publish)=>{
      if(fail)throw Object.assign(new Error('quota fixture'),{name:'QuotaExceededError'});
      const record={id,revision:(revision||0)+1};
      current={record,design:structuredClone(value),assets:media};saves.push({publish,...current});return record;
    }};
  const bridge={capture:()=>({design,assets}),restore:async(value,media)=>{restored={value,media};return [];}};
  const window={location:{hostname:'localhost',port:'5000'},JCNStudioDrafts:{...core,newId:()=> 'draft',identifyOwner:async()=>({key:'guest',unchanged:()=>true}),
    createStore:()=>store,autosave:(write,status)=>core.autosave(write,status,{setTimer:()=>1,clearTimer(){}})},
    JCNStudioDraftBridge:bridge,addEventListener(){},dispatchEvent(event){if(event.type==='jcn:studio-notice')notices.push(event.detail);}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-drafts'),'utf8'),{
    window,document:{getElementById:get,body:{hasAttribute:()=>false},addEventListener(){}},localStorage:{getItem:()=>null},
    indexedDB:{},Intl,Map,Set,JSON,Event,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}}
  });
  return {get,notices,saves,design,assets,restored:()=>restored};
}
test('explicit Save Draft confirms only a completed write and publishes unchanged saves for recovery',async()=>{
  const app=setup();
  await app.get('saveDraftButton').listeners.click();
  await app.get('saveDraftButton').listeners.click();
  assert.equal(app.saves.length,2);assert.ok(app.saves.every(save=>save.publish));
  assert.equal(app.notices.at(-1),'Design saved successfully. Saved on this device.');
  await app.get('jcnRecoverDraft').listeners.click();
  assert.deepEqual(app.restored().value.layers,app.design.layers);
  assert.equal(app.restored().media,app.assets);
});
test('quota failure shows an actionable failure and never a save-success notice',async()=>{
  const app=setup({fail:true});await app.get('saveDraftButton').listeners.click();
  assert.equal(app.saves.length,0);
  assert.match(app.notices.at(-1),/Unable to save.*storage is full/);
  assert.ok(app.notices.every(message=>!message.includes('saved successfully')));
});
