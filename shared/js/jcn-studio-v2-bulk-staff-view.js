(function(root){
  'use strict';
  // Read-only projection; no event handlers, HTTP calls or production actions.
  function display(data,role){
    if(!data||data.fixture_only!==true||data.actual_actions_enabled!==false||data.environment!=='sandbox'||!['cashier','inventory_staff','admin'].includes(role))return null;
    const safe=n=>Number.isSafeInteger(n)&&n>=0;
    if(![data.total_minor,data.initial_due_minor,data.amount_paid_minor,data.outstanding_minor].every(safe)||data.total_minor<=data.initial_due_minor||data.initial_due_minor<=0||data.total_minor-data.amount_paid_minor!==data.outstanding_minor||![0,data.initial_due_minor,data.total_minor].includes(data.amount_paid_minor))return null;
    const status=data.amount_paid_minor===0?'Unpaid':data.outstanding_minor===0?'Paid':'Partially Paid';
    if(data.payment_status!==status||data.deposit_verified!==(data.amount_paid_minor>0)||data.fully_paid!==(status==='Paid')||!Array.isArray(data.records))return null;
    const stages=status==='Unpaid'?[]:status==='Paid'?['deposit','balance']:['deposit'];
    if(data.records.length!==stages.length||data.records.some((r,i)=>r.stage!==stages[i]||r.amount_minor!==(i===0?data.initial_due_minor:data.total_minor-data.initial_due_minor)||typeof r.capture_id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(r.capture_id)))return null;
    const money=n=>'PHP '+(n/100).toFixed(2);
    return {heading:'Bulk payment summary (sandbox fixture)',status,total:money(data.total_minor),paid:money(data.amount_paid_minor),remaining:money(data.outstanding_minor),records:data.records.map(r=>({stage:r.stage,amount:money(r.amount_minor),capture_id:r.capture_id})),verification_eligible:role==='cashier'&&data.can_verify===true&&data.deposit_verified,preparation_eligible:role==='inventory_staff'&&data.can_prepare===true&&data.deposit_verified,release_eligible:role==='cashier'&&data.can_release===true&&data.fully_paid&&data.outstanding_minor===0,actual_actions_enabled:false};
  }
  const api=Object.freeze({display});
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.JCNBulkStaffView=api;
})(typeof window!=='undefined'?window:globalThis);
