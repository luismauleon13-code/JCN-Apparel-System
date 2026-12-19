// JCN Personal Fit Studio 2.0 — isolated UI regression test.
// Usage: node --test tests/jcn-studio-v2-phase1-ui.test.js
// Simulates DOM events and API responses; not a substitute for Playwright/browser E2E.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor(registry, tag='div', id='') {
    this.registry=registry; this.tag=tag; this._id=''; this.id=id; this.children=[];
    this.listeners={}; this.value=''; this.textContent=''; this.style={};
    this.dataset={}; this.className=''; this.disabled=false; this.readOnly=false;
    this.title=''; this.open=false; this.classList={add(){},remove(){},toggle(){}};
    if(id)registry.set(id,this);
  }
  get id(){return this._id}
  set id(value){this._id=value;if(value)this.registry.set(value,this)}
  set innerHTML(value) {
    this.raw=value;
    for(const match of value.matchAll(/id="([^"]+)"/g)) {
      if(!this.registry.has(match[1]))new Element(this.registry,'div',match[1]);
    }
  }
  get innerHTML(){return this.raw||''}
  append(...children){this.children.push(...children)}
  appendChild(element){this.append(element);return element}
  replaceChildren(...children){this.children=[...children]}
  before(){} after(){} insertBefore(element){this.children.unshift(element)}
  setAttribute(name,value){this[name]=value}
  focus(){this.focused=true}
  showModal(){this.open=true}
  close(){this.open=false}
  addEventListener(name,callback){(this.listeners[name]??=[]).push(callback)}
  dispatchEvent(event){
    const handlers=[...(this.listeners[event.type]||[]),...(this['on'+event.type]?[this['on'+event.type]]:[])];
    return Promise.all(handlers.map(fn=>fn({type:event.type,target:this})));
  }
  fire(type){return this.dispatchEvent({type})}
  createTHead(){return{insertRow:()=>new Element(this.registry,'tr')}}
  createTBody(){return{insertRow:()=>new Row(this.registry,'tr')}}
}
class Row extends Element{
  insertCell(){const c=new Element(this.registry,'td');this.append(c);return c}
}

function setup(validationPrice, respondToPreview) {
  const registry=new Map();
  const initial=[
    'shirtPanel','jcnStockHint','apparelCategoryFilter','demoProductList',
    'categoryResultCount','catalogSearch','productEmptyState',
    'summarySize','summaryColor','qtySummary','orderQty','garmentSubtotal',
    'itemPrice','increaseQty','decreaseQty','totalPrice',
    'jcnV2RightVariants','nextToDesign',
    'shirtSize','shirtColor','reviewButton','selectedProductName'
  ];
  for(const id of initial)new Element(registry,'div',id);
  const get=id=>registry.get(id);
  get('shirtSize').value='S'; get('shirtColor').value='Black';
  const doc={
    body:new Element(registry,'body'),
    getElementById:get,
    createElement:tag=>new Element(registry,tag),
    querySelector:selector=>selector==='.catalog-filter-row'?new Element(registry):null,
    addEventListener(){},querySelectorAll:()=>[]
  };
  const item1={id:'11111111-1111-4111-8111-111111111111',title:'Test Shirt',
    category:'T-Shirt',base_price:299,description:'Cotton test material',
    sizes:[{size:'S',qty:3,length:66,width:47,sleeve:20},{size:'M',qty:4,length:70,width:50,sleeve:22}],
    colors:['Black','White']};
  const item2={id:'22222222-2222-4222-8222-222222222222',title:'Alternative Shirt',
    category:'T-Shirt',base_price:399,description:'Polyester test material',
    sizes:[{size:'L',qty:9,length:72,width:54,sleeve:24}],colors:['Blue']};
  let productId=item1.id;
  const win={events:{},JCNStudio3DBridge:{selection:()=>({id:productId}),catalog:async()=>[item1,item2]},
    addEventListener(name,fn){(this.events[name]??=[]).push(fn)},
    emit(name){for(const fn of (this.events[name]||[]))fn({detail:null})}
  };
  win["JCNVariantAvailability"] =
    require('../shared/js/jcn-variant-availability');

  const previews=[];
  const fetchMock=async (url,opts={})=>{
    assert.ok(url.endsWith('/selection-preview'));
    const body=JSON.parse(opts.body);
    previews.push(body);
    const fixtureResponse=respondToPreview?.(body);
    if(fixtureResponse)return fixtureResponse;
    const pieces=body.variants.reduce((sum,v)=>sum+v.quantity,0);
    const unit=validationPrice ?? (body.product_id===item1.id?299:399);
    return{ok:true,json:async()=>({valid:true,total_quantity:pieces,garment_subtotal:pieces*unit})};
  };
  const entry=path.resolve(__dirname,'../customer/js/jcn-studio-v2-phase1.js');
  const source=fs.readFileSync(entry,'utf8');
  vm.runInNewContext(source,{
    document:doc,window:win,location:{hostname:'127.0.0.1',port:'5500'},
    fetch:fetchMock,setTimeout(fn){fn()},
    Event:class Event{constructor(type){this.type=type}},
    Intl,Number,String,Math,Set,Map,Promise
  },{filename:entry});
  return {get,win,previews,changeProduct(id){productId=id;win.emit('jcn:studio3d-selection')},
    async loaded(){await new Promise(resolve=>setImmediate(resolve))}};
}

test('BodyFit validates one exact size and color without editing added variants',async()=>{
  const app=setup(),$=app.get;
  const state=app.win.JCNStudioPhase1State;
  const productId='11111111-1111-4111-8111-111111111111';
  await app.loaded();
  $('jcnV2AddQty').value='2';
  await $('jcnV2Add').fire('click');
  await state.validateSelection();
  const saved=JSON.stringify(state.snapshot());
  await state.validateFitSize({productId,size:'M',color:'White'});
  assert.deepEqual(app.previews.at(-1),{product_id:productId,variants:[{size:'M',color:'White',quantity:1}]});
  assert.equal(JSON.stringify(state.snapshot()),saved);
  assert.equal(state.canContinue(),true);
});

test('BodyFit propagates a live stock rejection and rejects a stale product before checking',async()=>{
  const app=setup(undefined,()=>({ok:false,json:async()=>({valid:false,message:'Size is unavailable.'})}));
  await app.loaded();
  const state=app.win.JCNStudioPhase1State;
  const productId='11111111-1111-4111-8111-111111111111';
  await assert.rejects(state.validateFitSize({productId,size:'M',color:'White'}),/Size is unavailable/);
  app.changeProduct('22222222-2222-4222-8222-222222222222');
  await assert.rejects(state.validateFitSize({productId,size:'M',color:'White'}),/selected garment/);
  assert.equal(app.previews.length,1);
});

test('multi-size apparel matrix, stock checks, and synchronized review',async()=>{
  const app=setup(),$=app.get;
  await app.loaded();
  assert.equal($('jcnV2Info').textContent,'Cotton test material');
  assert.equal($('jcnV2Chart').parent?.open ?? false,false);
  assert.equal($('jcnV2SizeChoices').children.length,2);
  assert.equal($('jcnV2ColorChoices').children.length,2);
  assert.equal($('nextToDesign').disabled,true);

  $('jcnV2AddQty').value='2';
  await $('jcnV2Add').fire('click');
  assert.equal($('jcnV2Count').textContent,'2 pcs');
  assert.equal($('qtySummary').textContent,'×2');
  assert.match($('garmentSubtotal').textContent,/598/);
  assert.equal($('jcnV2RightVariants').children.length,2);
  assert.equal($('nextToDesign').disabled,true);

  await $('jcnV2Check').fire('click');
  assert.equal($('nextToDesign').disabled,false);

  $('jcnV2AddQty').value='1';
  await $('jcnV2Add').fire('click');
  assert.equal($('jcnV2Variants').children.length,1);
  assert.equal($('jcnV2Count').textContent,'3 pcs');
  assert.equal($('nextToDesign').disabled,true);

  await $('jcnV2Add').fire('click'); // would exceed size S stock=3
  assert.equal($('jcnV2Count').textContent,'3 pcs');
  assert.equal($('jcnV2Status').dataset.type,'error');

  $('shirtSize').value='M';$('shirtColor').value='White';
  await $('shirtSize').fire('change');await $('shirtColor').fire('change');
  app.win.emit('jcn:studio3d-selection');
  $('jcnV2AddQty').value='2';
  await $('jcnV2Add').fire('click');
  assert.equal($('jcnV2Count').textContent,'5 pcs');
  assert.match($('jcnV2Sum').textContent,/1,495/);
  assert.match($('garmentSubtotal').textContent,/1,495/);

  await $('jcnV2Check').fire('click');
  assert.equal($('nextToDesign').disabled,false);
  app.changeProduct('22222222-2222-4222-8222-222222222222');
  assert.equal($('jcnV2Count').textContent,'0 pcs');
  assert.equal($('nextToDesign').disabled,true);
  assert.equal($('summarySize').textContent,'Not selected');
  assert.match($('itemPrice').textContent,/399/);
  assert.equal($('reviewButton').disabled,true);
});


test('server price updates every subtotal and an edit restores the estimate',async()=>{
  const app=setup(245), $=app.get;
  await app.loaded();
  $('jcnV2AddQty').value='2';
  await $('jcnV2Add').fire('click');
  await $('jcnV2Check').fire('click');
  assert.match($('jcnV2Sum').textContent,/490/);
  assert.match($('garmentSubtotal').textContent,/490/);
  assert.match($('itemPrice').textContent,/245/);
  $('jcnV2AddQty').value='1';
  await $('jcnV2Add').fire('click');
  assert.match($('garmentSubtotal').textContent,/897/);
  assert.equal($('nextToDesign').disabled,true);
});

test('product chooser is hidden until requested and can be closed',async()=>{
  const app=setup(),$=app.get;
  await app.loaded();
  const chooser=$('jcnV2Browse');
  assert.ok(chooser);
  assert.equal(chooser.open,false);
  app.win.JCNStudioPhase1OpenCatalog();
  assert.equal(chooser.open,true);
  assert.equal($('catalogSearch').focused,true);
  const header=chooser.children.find(x=>x.className==='jcn-v2-browse-head');
  assert.ok(header);
  const close=header.children.find(x=>x.className==='jcn-v2-browse-close');
  assert.ok(close);
  await close.fire('click');
  assert.equal(chooser.open,false);
});

test('restored draft quantities keep their product and require validation again',async()=>{
  const app=setup(), $=app.get;
  await app.loaded();
  $('jcnV2AddQty').value='1';
  await $('jcnV2Add').fire('click');
  await $('jcnV2Check').fire('click');
  const selection=app.win.JCNStudioPhase1State;
  const saved=selection.snapshot();
  assert.equal(saved.validated,true);
  selection.restoreVariants({...saved,product_id:'wrong-product',variants:[]});
  assert.equal(selection.snapshot().validated,true);
  selection.restoreVariants(saved);
  assert.deepEqual(selection.snapshot().variants,saved.variants);
  assert.equal(selection.canContinue(),false);
  assert.equal($('nextToDesign').disabled,true);
  await $('jcnV2Check').fire('click');
  assert.equal(selection.canContinue(),true);
});

test('a selected size and color has one editor, with availability for additional combinations', async () => {
  const app=setup(), get=app.get;
  await app.loaded();
  assert.equal(get('jcnNewVariant').hidden,false);
  get('jcnV2AddQty').value='2';
  await get('jcnV2Add').fire('click');
  assert.equal(get('jcnNewVariant').hidden,true);
  assert.match(get('jcnV2Variants').children[0].children[0].children[0].textContent,/1 more available/);
  get('shirtColor').value='White';
  app.win.emit('jcn:studio3d-selection');
  assert.equal(get('jcnNewVariant').hidden,false);
  assert.equal(get('jcnV2AddQty').max,'1');
  await get('jcnV2Add').fire('click');
  assert.equal(get('jcnNewVariant').hidden,true);
  assert.equal(get('jcnV2Variants').children.length,2);
  assert.equal(get('jcnV2Count').textContent,'3 pcs');
  await get('jcnV2Variants').children[1].children[2].fire('click');
  assert.equal(get('jcnNewVariant').hidden,false);
  assert.equal(get('jcnV2Count').textContent,'2 pcs');
});

test('Quantity controls merge, enforce shared stock, invalidate confirmed totals and remove rows', async () => {
  const app=setup();
  const get=app.get;
  await app.loaded();
  const input=get('jcnV2AddQty');
  for(const invalid of ['0','1.5','4','']){
    input.value=invalid;
    await input.fire('input');
    assert.equal(get('jcnV2Add').disabled,true);
  }
  input.value='1';
  await get('jcnQtyMore').fire('click');
  assert.equal(input.value,'2');
  await get('jcnV2Add').fire('click');
  await get('jcnV2Add').fire('click');
  const rows=get('jcnV2Variants');
  assert.equal(rows.children.length,1);
  assert.equal(get('jcnV2Add').disabled,true);
  await get('jcnV2Check').fire('click');
  assert.equal(get('nextToDesign').disabled,false);
  await rows.children[0].children[1].children[0].fire('click');
  assert.equal(get('nextToDesign').disabled,true);
  assert.equal(get('jcnV2Count').textContent,'2 pcs');
  get('shirtColor').value='White';
  app.win.emit('jcn:studio3d-selection');
  await get('jcnV2Add').fire('click');
  assert.equal(rows.children.length,2);
  assert.equal(get('jcnV2Add').disabled,true);
  const first=rows.children[0].children[1].children[1];
  first.value='3';
  await first.fire('change');
  assert.equal(get('jcnV2Count').textContent,'3 pcs');
  await rows.children[0].children[2].fire('click');
  assert.equal(get('jcnV2Count').textContent,'1 pc');
  assert.match(get('jcnV2Sum').textContent,/299/);
  await rows.children[0].children[2].fire('click');
  assert.equal(rows.children[0].textContent,'No items selected yet.');
  assert.equal(get('jcnV2Check').disabled,true);
});

test('A stale selection confirmation cannot authorize later edits or stale prices', async () => {
  let complete;
  const app=setup(undefined,()=>new Promise(resolve=>{complete=resolve;}));
  await app.loaded();
  app.get('jcnV2AddQty').value='1';
  await app.get('jcnV2Add').fire('click');
  const pending=app.win.JCNStudioPhase1State.validateSelection();
  assert.equal(app.previews.length,1);
  assert.equal(app.get('jcnV2Check').disabled,true);
  await app.get('jcnV2Add').fire('click');
  complete({ok:true,json:async()=>({valid:true,garment_subtotal:1,total_quantity:1})});
  assert.equal(await pending,false);
  assert.equal(app.get('nextToDesign').disabled,true);
  assert.match(app.get('jcnV2Sum').textContent,/598/);
});
