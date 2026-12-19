const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function setup(){
  const nodes=new Map(), observers=new Map();
  class Node {
    constructor(){this.attrs={};this.dataset={};this.events={};this.children=[];this.hidden=false;this.textContent='';this.style={};}
    set id(value){this._id=value;nodes.set(value,this);}get id(){return this._id;}
    append(node){node.parent=this;this.children.push(node);}
    before(node){this.parent.append(node);}
    setAttribute(k,v){this.attrs[k]=v;}removeAttribute(k){delete this.attrs[k];}
    addEventListener(k,fn){this.events[k]=fn;}closest(){return null;}
    getBoundingClientRect(){return this.id==='jcnStudioActionTip'?{width:280,height:50}:{left:375,top:800,bottom:830};}
    contains(node){return this.children.includes(node);}
  }
  const body=new Node();
  for(const id of ['reviewButton','saveDraftButton']){
    const node=new Node();node.id=id;node.disabled=true;node.textContent='Unavailable action';
    node.dataset.disabledReason='Final customization pricing and approval are not available yet.';body.append(node);
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-guidance'),'utf8'),{
    document:{
      body,
      getElementById:id=>nodes.get(id),
      createElement:()=>new Node(),
      querySelector:()=>null,
      querySelectorAll:()=>[],
      addEventListener(){}
    },
    window:{JCNStudio3DBridge:{selection:()=>null},addEventListener(){}},innerWidth:390,innerHeight:844,
    MutationObserver:class{constructor(fn){this.fn=fn;}observe(node){observers.set(node,this.fn);}}
  });
  return {nodes,observers};
}
test('disabled controls explain themselves on focus and tap, remain disabled, and constrain tooltips to mobile viewport',()=>{
  const {nodes}=setup(),button=nodes.get('reviewButton'),wrapper=button.parent,tip=nodes.get('jcnStudioActionTip');
  assert.equal(wrapper.tabIndex,0);assert.equal(wrapper.attrs['aria-disabled'],'true');
  assert.equal(wrapper.attrs['aria-describedby'],'reviewButtonReason');
  wrapper.events.focus();assert.equal(tip.hidden,false);assert.match(tip.textContent,/pricing/);
  assert.ok(parseFloat(tip.style.left)+280<=390);assert.ok(parseFloat(tip.style.top)+50<=844);
  let prevented=false;wrapper.events.click({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.equal(button.disabled,true);
});
test('a refreshed disabled reason stays visible on the focused action',()=>{
  const {nodes,observers}=setup(),button=nodes.get('reviewButton'),wrapper=button.parent,tip=nodes.get('jcnStudioActionTip');
  wrapper.events.focus();
  button.dataset.disabledReason='Confirm the selected garment.';
  observers.get(button)();
  assert.equal(tip.hidden,false);
  assert.equal(tip.textContent,button.dataset.disabledReason);
  nodes.get('saveDraftButton').parent.events.pointerleave();
  assert.equal(tip.hidden,false);
  wrapper.events.blur();
  assert.equal(tip.hidden,true);
});

test('resolved business reasons remove the focus stop and tooltip without intercepting enabled clicks',()=>{
  const {nodes,observers}=setup(),button=nodes.get('reviewButton'),wrapper=button.parent,tip=nodes.get('jcnStudioActionTip');
  wrapper.events.focus();button.disabled=false;observers.get(button)();
  assert.equal(tip.hidden,true);assert.equal(wrapper.tabIndex,-1);
  assert.equal(wrapper.attrs['aria-disabled'],undefined);assert.equal(wrapper.dataset.disabled,'false');
  wrapper.events.click({preventDefault(){throw Error('Enabled click was intercepted');}});
});
