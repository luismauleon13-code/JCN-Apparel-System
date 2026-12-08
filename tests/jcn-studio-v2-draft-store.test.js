const assert = require('node:assert/strict');
const test = require('node:test');
const { autosave, designSnapshot, identifyOwner } = require('../customer/js/jcn-studio-v2-draft-store');

test('autosave waits for the idle interval and saves only the newest edit', async () => {
  let timer;
  const events = [], writes = [];
  const saver = autosave(async value => { writes.push(value); }, value => events.push(value), {
    setTimer(callback, delay) { assert.equal(delay, 650); timer=callback; return 1; },
    clearTimer() { timer=null; }
  });
  saver.queue('moved');
  saver.queue('rotated');
  saver.queue('released');
  assert.deepEqual(writes,[]);
  assert.equal(saver.dirty(),true);
  assert.equal(typeof timer,'function');
  timer();
  assert.equal(await saver.flush(),true);
  assert.deepEqual(writes,['released']);
  assert.deepEqual(events,['unsaved','unsaved','unsaved','saving','saved']);
  assert.equal(saver.dirty(),false);
});

test('edits made during a save are serialized and a quota failure stays dirty until retried', async () => {
  let release;
  let first = true;
  let quota = true;
  const events = [], writes = [];
  const saver = autosave(async value => {
    writes.push(value);
    if (first) { first=false; await new Promise(resolve=>{release=resolve;}); }
    else if (quota) throw new DOMException('Test quota', 'QuotaExceededError');
  }, (state, cause) => events.push([state,cause?.name]), { setTimer:()=>1, clearTimer() {} });
  saver.queue('first');
  const flushing=saver.flush();
  saver.queue('more recent');
  release();
  assert.equal(await flushing,false);
  assert.equal(saver.dirty(),true);
  assert.deepEqual(events.at(-1),['failed','QuotaExceededError']);
  quota=false;
  assert.equal(await saver.flush(),true);
  assert.deepEqual(writes,['first','more recent','more recent']);
  assert.deepEqual(events.at(-1),['saved',undefined]);
});

const pixelLayer = { id: 1, kind: 'image', name: 'Logo', assetId: 'image1', sourcePixels: {width:48,height:16},
  side:'back', x:37.5, y:62, scale:125, rotate:-45, opacity:53, hidden:true, locked:true };
const design = { format:1, productId:'product', modelId:'model', garmentName:'Garment', fitPreference:'Loose',
  variants:[{size:'M',color:'White',quantity:2}], placement:'back', presentation:'avatar', angle:'back', step:'review',
  layers:{front:[],back:[pixelLayer]}, history:{undo:[{front:[],back:[]}],redo:[]} };

test('draft schema retains exact image transforms, order history and variants while excluding private and unverified fields', () => {
  const result=designSnapshot({ ...design, variants:[{...design.variants[0],price:20}], validated:true, token:'secret',
    payment:'data', manual:{chest:100}, layers:{front:[],back:[{...pixelLayer, url:'blob:temp'}]} });
  assert.deepEqual(result.layers.back[0],pixelLayer);
  assert.deepEqual(result.history,design.history);
  assert.deepEqual(result.variants,design.variants);
  assert.equal(result.presentation,'avatar');
  assert.equal(result.fitPreference,'Loose');
  for (const key of ['validated','token','payment','manual']) assert.equal(Object.hasOwn(result,key),false);
});

test('corrupted or unsupported draft data is rejected without partially normalizing transforms', () => {
  for (const damaged of [
    { ...design, format:2 }, { ...design, layers:null }, { ...design, layers:{front:[],back:[pixelLayer,pixelLayer]} },
    { ...design, layers:{front:[],back:[{...pixelLayer,assetId:''}]} },
    { ...design, layers:{front:[],back:[{...pixelLayer,x:Infinity}]} },
    { ...design, history:{undo:[],redo:[{front:[],back:null}]} },
    { ...design, variants:[{size:'M',color:'White',quantity:31}] }
  ]) assert.throws(()=>designSnapshot(damaged),{name:'DraftDataError'});
});

test('drafts preserve Split View and explicit single-view preferences without changing the artwork chart', () => {
  for (const presentation of ['split','editor','garment','avatar',undefined]) {
    const restored = designSnapshot({...design,presentation});
    assert.equal(restored.presentation,presentation ?? 'split');
    assert.equal(restored.placement,'back');
    assert.deepEqual(restored.layers,design.layers);
    assert.deepEqual(restored.history,design.history);
  }
});

test('legacy text-only drafts import positions, fit and quantities and require new validation', () => {
  const result=designSnapshot({ product:'old', placement:'back', step:'design', fitPreference:'Regular',
    orderSelection:{variants:[{size:'M',color:'Red',quantity:1,price:99}],validated:true},
    layers:{front:[],back:[{id:3,kind:'text',text:'Hello',x:67},pixelLayer]} },true);
  assert.equal(result.productId,'old');
  assert.equal(result.layers.back.length,1);
  assert.equal(result.layers.back[0].x,67);
  assert.equal(result.layers.back[0].scale,100);
  assert.deepEqual(result.variants,[{size:'M',color:'Red',quantity:1}]);
  assert.equal(result.validated,undefined);
});

test('customer scopes require verified identity and are invalidated when auth changes', async () => {
  const data=new Map();
  const storage={getItem:key=>data.get(key)??null};
  const noServer=()=>{throw Error('Must not request guest verification');};
  const guest=await identifyOwner(storage,noServer);
  assert.equal(guest.key,'guest');
  data.set('customerUser',JSON.stringify({id:'100',role:'customer'}));
  assert.equal(guest.unchanged(),false);
  await assert.rejects(identifyOwner(storage,noServer),{name:'DraftOwnerError'});
  data.set('customerToken','mock-token');
  const first=await identifyOwner(storage,async (id,token)=> { assert.equal(token,'mock-token');return id; });
  assert.equal(first.key,'customer:100');
  await assert.rejects(identifyOwner(storage,async()=> '101'),{name:'DraftOwnerError'});
  data.set('customerToken','new-session');
  assert.equal(first.unchanged(),false);
  await assert.rejects(identifyOwner(storage,async id=>{data.delete('customerToken');return id;}),{name:'DraftOwnerError'});
});
