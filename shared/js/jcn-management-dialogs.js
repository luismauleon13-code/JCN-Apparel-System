(function(root){
  'use strict';
  let active=false;
  function show(message, options={}){
    const doc=root.document;
    if(active || !doc?.body) return Promise.resolve(false);
    const dialog=doc.createElement('dialog');
    if(typeof dialog.showModal!=='function')return Promise.resolve(false);
    active=true;
    const previous=doc.activeElement;
    dialog.className='jcn-management-dialog';
    dialog.setAttribute('aria-labelledby','jcn-dialog-title');
    dialog.setAttribute('aria-describedby','jcn-dialog-message');
    const create=(tag,cls,text)=>{const n=doc.createElement(tag);n.className=cls;if(text!==undefined)n.textContent=text;return n;};
    const emblem=create('div','jcn-dialog-emblem','JCN');emblem.setAttribute('aria-hidden','true');
    const title=create('h2','',''+(options.title||'Please confirm'));title.id='jcn-dialog-title';
    const detail=create('p','',String(message));detail.id='jcn-dialog-message';
    const actions=create('div','jcn-dialog-actions');
    const no=create('button','jcn-dialog-cancel','Cancel');no.type='button';
    const yes=create('button','jcn-dialog-confirm',options.confirmText||'Confirm');yes.type='button';
    if(!options.information)actions.append(no);actions.append(yes);
    dialog.append(emblem,title,detail,actions);doc.body.append(dialog);
    return new Promise(resolve=>{
      let accepted=false, finished=false;
      function done(){if(finished)return;finished=true;active=false;dialog.remove();if(previous?.isConnected&&!previous.disabled)previous.focus();resolve(accepted);}
      function close(value){accepted=value;if(dialog.open)dialog.close();else done();}
      no.addEventListener('click',()=>close(false));yes.addEventListener('click',()=>close(true));
      dialog.addEventListener('cancel',e=>{e.preventDefault();close(false);});dialog.addEventListener('close',done,{once:true});
      try{dialog.showModal();(options.information?yes:no).focus();}catch{done();}
    });
  }
  root.JCNManagementDialogs=Object.freeze({
    confirm:(message,options)=>show(message,options),
    alert:(message,options)=>show(message,{title:'Notice',...options,information:true,confirmText:'OK'})
  });
})(globalThis);
