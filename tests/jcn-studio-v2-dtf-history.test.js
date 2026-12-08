const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const dtf=require('../customer/js/jcn-studio-v2-dtf');
test('the DTF control requires explicit confirmation before applying a multi-layer resize',()=>{
  const source=fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-dtf-editor'),'utf8');
  const controller=source.slice(source.indexOf('  function resizeSelected(){'),source.indexOf("  resize.addEventListener('click',resizeSelected)"));
  const layers=[{id:1,x:40,y:50,scale:100},{id:2,x:60,y:50,scale:100}];
  let confirm=false,asked=0,applied=0;
  const context={render(){},dtf,canvas:{},resize:{dataset:{physical:'false'}},resizeStatus:{},
    design:{side:()=> 'front',selection:()=>layers,applyPrintTransforms:()=>{applied++;return true;}},
    guide:()=>({left:20,right:80,top:20,bottom:80,verified:false}),
    bridge:{layers:()=>({front:layers}),artwork:{footprint:(_canvas,layer)=>({left:layer.x-5,right:layer.x+5,top:45,bottom:55}),axisBounds:box=>box}},
    window:{confirm:()=>{asked++;return confirm;}}};
  vm.runInNewContext(controller,context);
  context.resizeSelected();assert.equal(asked,1);assert.equal(applied,0);
  confirm=true;context.resizeSelected();assert.equal(asked,2);assert.equal(applied,1);
  assert.match(context.resizeStatus.textContent,/Physical inches and DPI remain unverified/);
});
test('artwork-only DTF application is one undoable change and preserves unrelated front and back layers',()=>{
  const source=fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-phase1-base'),'utf8');
  const state={step:'design',layers:{front:[{id:1,x:50,y:50,scale:100},{id:2,x:25,y:25,scale:100}],
    back:[{id:3,x:45,y:45,scale:110}]},selectedId:1};
  const undoStack=[],redoStack=[],events=[];
  const context={state,activeTransform:null,adjustment:null,undoStack,redoStack,checkedLayers:new Set(),
    selectedLayers:()=>state.layers.front.filter(item=>item.id===1),
    captureHistory:()=>undoStack.push(JSON.stringify(state.layers)),renderLayers:()=>events.push('layers-and-draft')};
  const start=source.indexOf('    applyPrintTransforms(transforms){');
  const end=source.indexOf('    selectSurfaceLayer,',start);
  const history=source.slice(source.indexOf('  function undo()'),source.indexOf('  const measurementFields='));
  vm.runInNewContext('const design={'+source.slice(start,end)+'};'+history+';globalThis.api={design,undo,redo};',context);
  const before=JSON.stringify(state.layers);
  const plan=dtf.fitArtwork([{layer:state.layers.front[0],box:{left:40,right:60,top:40,bottom:60}}],
    {left:30,right:70,top:30,bottom:70,verified:true});
  assert.equal(context.api.design.applyPrintTransforms(plan.transforms),true);
  const resized=JSON.stringify(state.layers);
  assert.equal(state.layers.front[0].scale,200);assert.equal(state.layers.front[1].scale,100);
  assert.equal(state.layers.back[0].scale,110);assert.equal(undoStack.length,1);
  context.api.undo();assert.equal(JSON.stringify(state.layers),before);
  context.api.redo();assert.equal(JSON.stringify(state.layers),resized);
  assert.equal(events.length,3);
  state.layers.front[0].locked=true;
  assert.equal(context.api.design.applyPrintTransforms(plan.transforms),false);
});
