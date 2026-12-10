const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const sizing=require('../customer/js/jcn-studio-v2-sizing');
const source=fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-phase1-base'),'utf8');
const camera=fs.readFileSync(require.resolve('../customer/js/jcn-bodyfit-camera'),'utf8');
function setup({chart=[{size:'M',width:21,qty:4},{size:'L',width:23,qty:8}], agrees=true}={}) {
  const nodes=new Map();
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{id,hidden:true,disabled:false,textContent:'',value:'Regular',dataset:{},
      parentElement:{append(n){n.parentElement=this;}},append(n){n.parentElement=this;},
      after(n){n.parentElement=this.parentElement;},scrollIntoView(){this.scrolled=true;},focus(){this.focused=true;},
      addEventListener(name,fn){this[name]=fn;}});
    return nodes.get(id);
  };
  const state={product:'fixture',color:'Black',fitMethod:'auto',fitPreference:'Regular',manual:{}};
  const window={JCNStudioPhase1State:{sizeChart:()=>chart},JCNStudioSizing:sizing};
  const context={window,$:get,state,currentProduct:()=>({name:'Synthetic tee'}),document:{querySelectorAll:()=>[]},
    AbortController,Date,results:get('bodyFitResults'),sizingStatus:get('bodyFitSizingStatus'),
    measuredChest:get('bodyFitMeasuredChest'),scanPreference:get('bodyFitScanPreference'),accept:get('bodyFitAccept'),
    front:{ok:true,mode:'upper'},side:null,comparison:null,phase:'scanning',
    measure:{compareViews:()=>({agrees,front:70,side:70}),proportions:()=>({shoulder:40,hip:70})},
    release(){},sync(){get('bodyFitResults').hidden=false;},say(){},sizingMessage:m=>get('bodyFitSizingStatus').textContent=m};
  vm.createContext(context);
  const cut=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i);return s.slice(i,j);};
  vm.runInContext(cut(source,'  const measurementFields=','  function captureDraft()')+'\n'+
    cut(camera,'  function renderScanRecommendation','  const measuredChest =')+'\n'+
    cut(camera,'  function complete(sample)','/* =========================================================')+'\n'+
    cut(camera,'function invalidateAssistedRecommendation','  dialog.addEventListener')+'\ncomplete({ok:true,mode:"upper"});',context);
  return {get,state,submit(chest){get('bodyFitMeasuredChest').valueAsNumber=chest;get('bodyFitAccept').click();}};
}
test('scan completion exposes explicit measured chest prompt and scrolls to results',()=>{
  const a=setup(); assert.equal(a.get('bodyFitResults').hidden,false);assert.equal(a.get('bodyFitResults').scrolled,true);
  assert.equal(a.get('bodyFitMeasuredChest').focused,true);assert.match(a.get('bodyFitSizingStatus').textContent,/Enter your measured chest/);
  assert.match(a.get('bodyFitRecommendedSize').textContent,/Confirm your chest/);assert.equal(a.get('applyBodyFit').disabled,true);
});
test('actual camera confirmation computes a size and enables available recommendation',()=>{
  const a=setup();a.submit(96);assert.equal(a.state.fitResult.size,'M');assert.match(a.get('bodyFitRecommendedSize').textContent,/size: M/);
  assert.match(a.get('bodyFitSizingStatus').textContent,/Available/);assert.equal(a.get('applyBodyFit').disabled,false);
});
test('out-of-stock recommendation is displayed but cannot be applied',()=>{
  const a=setup({chart:[{size:'M',width:21,qty:0},{size:'L',width:23,qty:8}]});a.submit(96);
  assert.equal(a.state.fitResult.size,'M');assert.match(a.get('bodyFitSizingStatus').textContent,/Out of stock/);assert.equal(a.get('applyBodyFit').disabled,true);
});
test('missing chart reports failure rather than falsely claiming a recommendation',()=>{
  const a=setup({chart:[]});a.submit(96);assert.match(a.get('bodyFitSizingStatus').textContent,/No size recommendation yet/);
  assert.match(a.get('manualStatus').textContent,/no configured physical size-chart/);assert.equal(a.get('applyBodyFit').disabled,true);
});
test('invalid chest and changed measurements invalidate previously calculated size',()=>{
  const a=setup();a.submit(96);a.get('bodyFitMeasuredChest').input();assert.equal(a.state.fitResult,null);assert.equal(a.get('applyBodyFit').disabled,true);
  a.submit(49);assert.match(a.get('bodyFitSizingStatus').textContent,/50 to 180/);
});
test('mismatched scan views direct to retake or manual measurements',()=>{
  const a=setup({agrees:false});assert.match(a.get('bodyFitSizingStatus').textContent,/views do not agree/);assert.equal(a.get('applyBodyFit').disabled,true);
});
