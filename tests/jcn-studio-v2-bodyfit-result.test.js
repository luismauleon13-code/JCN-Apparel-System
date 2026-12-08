// Execute the actual result controller and apply handler with isolated UI/API fixtures.
// This checks application state transitions; camera hardware and browser layout are separate acceptance checks.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup({changeChart=false,rejectStock=false}={}){
  const nodes=new Map(),calls=[];
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{id,hidden:true,disabled:false,textContent:'',dataset:{},open:true,
      parentElement:{append(node){node.parentElement=this;}},append(node){node.parentElement=this;},
      closest(){return {};},close(){this.open=false;},dispatchEvent(event){calls.push(['picker',this.value,event.type]);}});
    return nodes.get(id);
  };
  const state={product:'fixture',color:'Black',step:'shirt',fitMethod:'auto',fitPreference:'Regular',manual:{}};
  let chart=[{size:'S',width:19,qty:2},{size:'M',width:21,qty:3}];
  const phase={sizeChart:()=>chart,refreshCatalog:async()=>{},validateFitSize:async selection=>{
    calls.push(['stock',selection.size]);if(rejectStock)throw Error('Out of stock');}};
  const window={JCNStudioPhase1State:phase,JCNStudioSizing:require('../customer/js/jcn-studio-v2-sizing')};
  const context={window,$:get,state,document:{querySelectorAll:()=>[]},AbortController,Date,
    currentProduct:()=>({name:'Fixture tee',sizes:['S','M']}),notifyDraft(){},showToast:message=>calls.push(['notice',message]),
    loadCatalog:async()=>{calls.push(['catalog']);if(changeChart)chart=[{size:'S',width:19,qty:2},{size:'M',width:22,qty:3}];},
    Event:class{constructor(type){this.type=type;}}};
  const source=fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-phase1-base'),'utf8');
  const controller=source.slice(source.indexOf('  const measurementFields='),source.indexOf('  function captureDraft()'));
  const apply=source.slice(source.indexOf("  $('applyBodyFit').onclick=async()=>{"),source.indexOf("  $('catalogSearch').addEventListener"));
  vm.runInNewContext(controller+'\n'+apply,context);
  const evidence={productId:'fixture',scanId:'scan1',expiresAt:Date.now()+60000,
    calibration:{status:'verified',source:'Synthetic calibration'},
    measurement:{status:'verified',kind:'chest-circumference',unit:'cm',value:96,source:'Synthetic tape reference'}};
  return {get,state,calls,review:e=>window.JCNStudioBodyFit.reviewScan({front:{ok:true},side:{ok:true},comparison:{agrees:true},scanId:'scan1',evidence:e}),evidence};
}
test('a completed uncalibrated scan displays an unavailable result in Review your scan without opening manual sizing',()=>{
  const app=setup();app.review(null);
  assert.equal(app.state.fitMethod,'auto');
  assert.equal(app.get('bodyFitRecommendation').parentElement,app.get('bodyFitResults'));
  assert.match(app.get('manualStatus').textContent,/unavailable.*physical scale/);
  assert.equal(app.get('applyBodyFit').hidden,false);assert.equal(app.get('applyBodyFit').disabled,true);
});
test('a verified synthetic scan computes M and revalidates catalog and live stock before applying the picker',async()=>{
  const app=setup();app.review(app.evidence);
  assert.match(app.get('bodyFitRecommendedSize').textContent,/M/);
  await app.get('applyBodyFit').onclick();
  assert.deepEqual(app.calls.slice(0,3),[['catalog'],['stock','M'],['picker','M','change']]);
  assert.equal(app.get('bodyfitPanel').open,false);
});
test('changed charts or rejected live stock leave the scan recommendation unapplied',async()=>{
  for(const options of [{changeChart:true},{rejectStock:true}]){
    const app=setup(options);app.review(app.evidence);await app.get('applyBodyFit').onclick();
    assert.ok(app.calls.every(call=>call[0]!=='picker'));
    assert.equal(app.get('bodyfitPanel').open,true);
    assert.match(app.get('bodyFitStockStatus').textContent,/changed|Out of stock/);
  }
});
