(function(){
'use strict';
// Generated only from synthetic backend fixtures. Never requests real orders.
const scenarios=[{"label":"Unpaid","data":{"quantity":20,"subtotal_minor":700000,"shipping_minor":20000,"total_minor":720000,"downpayment_minor":350000,"initial_due_minor":370000,"balance_due_minor":350000,"amount_paid_minor":0,"outstanding_minor":720000,"payment_status":"Unpaid","next_stage":"deposit","environment":"sandbox","order_id":"00000001-1111-4111-8111-111111111111","deposit_verified":false,"fully_paid":false,"can_verify":false,"can_prepare":false,"can_release":false,"records":[],"fixture_only":true,"actual_actions_enabled":false}},{"label":"Deposit received — awaiting cashier","data":{"quantity":20,"subtotal_minor":700000,"shipping_minor":20000,"total_minor":720000,"downpayment_minor":350000,"initial_due_minor":370000,"balance_due_minor":350000,"amount_paid_minor":370000,"outstanding_minor":350000,"payment_status":"Partially Paid","next_stage":"balance","environment":"sandbox","order_id":"00000001-1111-4111-8111-111111111111","deposit_verified":true,"fully_paid":false,"can_verify":true,"can_prepare":false,"can_release":false,"records":[{"stage":"deposit","amount_minor":370000,"capture_id":"FIXTURE-CAP-5","verified_at":"2026-12-12T10:00:00Z"}],"fixture_only":true,"actual_actions_enabled":false}},{"label":"Deposit verified — preparation allowed","data":{"quantity":20,"subtotal_minor":700000,"shipping_minor":20000,"total_minor":720000,"downpayment_minor":350000,"initial_due_minor":370000,"balance_due_minor":350000,"amount_paid_minor":370000,"outstanding_minor":350000,"payment_status":"Partially Paid","next_stage":"balance","environment":"sandbox","order_id":"00000001-1111-4111-8111-111111111111","deposit_verified":true,"fully_paid":false,"can_verify":false,"can_prepare":true,"can_release":false,"records":[{"stage":"deposit","amount_minor":370000,"capture_id":"FIXTURE-CAP-5","verified_at":"2026-12-12T10:00:00Z"}],"fixture_only":true,"actual_actions_enabled":false}},{"label":"Prepared — balance outstanding","data":{"quantity":20,"subtotal_minor":700000,"shipping_minor":20000,"total_minor":720000,"downpayment_minor":350000,"initial_due_minor":370000,"balance_due_minor":350000,"amount_paid_minor":370000,"outstanding_minor":350000,"payment_status":"Partially Paid","next_stage":"balance","environment":"sandbox","order_id":"00000001-1111-4111-8111-111111111111","deposit_verified":true,"fully_paid":false,"can_verify":false,"can_prepare":false,"can_release":false,"records":[{"stage":"deposit","amount_minor":370000,"capture_id":"FIXTURE-CAP-5","verified_at":"2026-12-12T10:00:00Z"}],"fixture_only":true,"actual_actions_enabled":false}},{"label":"Fully paid — ready for release","data":{"quantity":20,"subtotal_minor":700000,"shipping_minor":20000,"total_minor":720000,"downpayment_minor":350000,"initial_due_minor":370000,"balance_due_minor":350000,"amount_paid_minor":720000,"outstanding_minor":0,"payment_status":"Paid","next_stage":null,"environment":"sandbox","order_id":"00000001-1111-4111-8111-111111111111","deposit_verified":true,"fully_paid":true,"can_verify":false,"can_prepare":false,"can_release":true,"records":[{"stage":"deposit","amount_minor":370000,"capture_id":"FIXTURE-CAP-5","verified_at":"2026-12-12T10:00:00Z"},{"stage":"balance","amount_minor":350000,"capture_id":"FIXTURE-CAP-6","verified_at":"2026-12-12T10:00:00Z"}],"fixture_only":true,"actual_actions_enabled":false}}];
const loc=window.location;
if(!loc||loc.protocol!=='http:'||!['localhost','127.0.0.1'].includes(loc.hostname)||!['5000','5500'].includes(loc.port)||new URLSearchParams(loc.search).get('bulk_staff_preview')!=='1')return;
const page=loc.pathname.split('/').pop().toLowerCase();
const role=page==='cashier-dashboard.html'?'cashier':page==='order-preparation.html'?'inventory_staff':null;
if(!role||!window.JCNBulkStaffView)return;
function mount(){
 if(document.getElementById('jcn-bulk-staff-preview'))return;
 const host=document.querySelector('main, [role="main"], .main-content, .main')||document.body;
 if(!host)return;
 function el(tag,text,parent){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(parent)parent.appendChild(e);return e;}
 const panel=el('section',undefined);panel.id='jcn-bulk-staff-preview';panel.setAttribute('aria-label','Synthetic bulk payment preview');
 Object.assign(panel.style,{boxSizing:'border-box',margin:'16px 0',padding:'18px',border:'1px solid #b39a57',borderRadius:'12px',background:'var(--card-bg, transparent)',color:'inherit',maxWidth:'100%',overflowWrap:'anywhere'});
 el('h2',role==='cashier'?'Bulk payment — cashier preview':'Bulk payment — inventory preview',panel);
 el('p','LOCAL MOCK ONLY · Synthetic order · No real payment, stock movement or staff authorization.',panel);
 const label=el('label','Test scenario: ',panel);label.htmlFor='jcn-bulk-staff-scenario';
 const select=el('select',undefined,panel);select.id='jcn-bulk-staff-scenario';
 scenarios.forEach((s,i)=>{const option=el('option',s.label,select);option.value=String(i);});select.value='2';
 const out=el('div',undefined,panel);out.setAttribute('aria-live','polite');
 function render(){
  out.replaceChildren();const v=window.JCNBulkStaffView.display(scenarios[Number(select.value)]?.data,role);
  if(!v){el('p','Verified mock data unavailable.',out);return;}
  const list=el('dl',undefined,out);
  for(const [k,val] of [['Payment status',v.status],['Total',v.total],['Verified mock payment',v.paid],['Outstanding balance',v.remaining]]){el('dt',k,list);el('dd',val,list);}
  if(role==='cashier'){
   el('h3','Separate payment records (mock)',out);
   if(!v.records.length)el('p','No verified mock captures.',out);
   else {const rows=el('ul',undefined,out);for(const r of v.records)el('li',(r.stage==='deposit'?'Downpayment + shipping':'Remaining balance')+' — '+r.amount+' — '+r.capture_id,rows);}
  }
  const actions=role==='cashier'?[['Verify Payment',v.verification_eligible],['Release Order',v.release_eligible]]:[['Prepare Order',v.preparation_eligible]];
  for(const [name,eligible] of actions){el('p',name+': '+(eligible?'Eligible in simulation':'Blocked in simulation'),out);const b=el('button',name+' (mock only)',out);b.type='button';b.disabled=true;}
 }
 select.addEventListener('change',render);render();host.insertBefore(panel,host.firstChild);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
