// A focusable explanation target for native disabled buttons. Business actions stay disabled.
(() => {
  const ids=['jcnV2Add','jcnV2Check','nextToDesign','applyBodyFit','saveDraftButton','reviewButton','jcnDtfResize'];
  const tip=document.createElement('div');
  tip.id='jcnStudioActionTip';tip.className='jcn-action-tip';tip.setAttribute('role','tooltip');tip.hidden=true;
  document.body.append(tip);
  let current=null;
  function hide(){tip.hidden=true;current=null;}
  function show(wrapper,button){
    if(!button.disabled || button.hidden || !button.dataset.disabledReason)return;
    (button.closest('dialog') || document.body).append(tip);
    tip.textContent=button.dataset.disabledReason;tip.hidden=false;current=wrapper;
    const rect=wrapper.getBoundingClientRect(), size=tip.getBoundingClientRect();
    tip.style.left=Math.max(8,Math.min(innerWidth-size.width-8,rect.left))+'px';
    tip.style.top=Math.max(8,Math.min(innerHeight-size.height-8,
      rect.bottom+size.height+8<innerHeight?rect.bottom+6:rect.top-size.height-6))+'px';
  }
  for(const id of ids){
    const button=document.getElementById(id);
    if(!button)continue;
    const wrapper=document.createElement('span');wrapper.className='jcn-action-help';
    button.before(wrapper);wrapper.append(button);
    const explanation=document.createElement('span');
    explanation.id=id+'Reason';explanation.hidden=true;wrapper.append(explanation);
    function sync(){
      wrapper.hidden=button.hidden;
      wrapper.dataset.disabled=String(button.disabled);
      wrapper.tabIndex=button.disabled && !button.hidden?0:-1;
      if(button.disabled){
        wrapper.setAttribute('role','group');wrapper.setAttribute('aria-disabled','true');
        wrapper.setAttribute('aria-label',button.textContent);
        explanation.textContent=button.dataset.disabledReason || 'Unavailable';
        wrapper.setAttribute('aria-describedby',explanation.id);
      }else for(const attribute of ['role','aria-disabled','aria-label','aria-describedby','aria-description'])wrapper.removeAttribute(attribute);
      if(current===wrapper)hide();
    }
    wrapper.addEventListener('pointerenter',()=>show(wrapper,button));
    wrapper.addEventListener('pointerleave',hide);
    wrapper.addEventListener('focus',()=>show(wrapper,button));
    wrapper.addEventListener('blur',hide);
    wrapper.addEventListener('click',event=>{if(button.disabled){event.preventDefault();show(wrapper,button);}});
    wrapper.addEventListener('keydown',event=>{
      if(button.disabled && ['Enter',' '].includes(event.key)){event.preventDefault();show(wrapper,button);}
    });
    new MutationObserver(sync).observe(button,{attributes:true,attributeFilter:['disabled','hidden','data-disabled-reason']});
    sync();
  }
  function syncSave(){
    const button=document.getElementById('saveDraftButton');
    button.disabled=!window.JCNStudio3DBridge.selection();
    button.dataset.disabledReason='Choose a garment before saving.';
  }
  window.addEventListener('jcn:studio3d-selection',syncSave);syncSave();
  document.addEventListener('keydown',event=>{if(event.key==='Escape')hide();});
  document.addEventListener('scroll',hide,true);
  window.addEventListener('resize',hide);
  document.addEventListener('pointerdown',event=>{if(current && !current.contains(event.target))hide();});
})();
