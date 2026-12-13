/* Step 11E.1: read-only view-model contract, not loaded by existing pages yet. */
(function(root){
  "use strict";
  function minor(n){if(!/^\d+$/.test(String(n))||!Number.isSafeInteger(Number(n)))throw Error("Invalid amount");return Number(n);}
  function peso(n){if(!/^\d+(?:\.\d{1,2})?$/.test(String(n)))throw Error("Invalid peso amount");const [a,b=""]=String(n).split(".");return minor(BigInt(a)*100n+BigInt(b.padEnd(2,"0")));}
  function checkout(preview){
    if(preview?.bulk!==true)return null;
    const p=preview.payment_options?.PayPal;
    if(!p||p.bulk!==true||p.policy!=="custom-items-half"||preview.payment_options?.COD!==null)throw Error("Unverified bulk quote");
    if(!Array.isArray(preview.items)||!preview.items.length||preview.items.some(i=>i.source!=="studio-v2"||i.is_customized!==true||!i.approved_design_id||i.approved_design_id!==preview.items[0].approved_design_id||i.approved_design_version!==preview.items[0].approved_design_version))throw Error("One approved design required");
    const quantity=preview.items.reduce((s,i)=>s+minor(i.quantity),0);
    if(quantity<10||quantity>30||preview.items.some(i=>minor(i.quantity)<1))throw Error("Invalid bulk quantity");
    const subtotal=peso(preview.subtotal), shipping=peso(preview.shipping?.delivery_fee), total=minor(subtotal+shipping), deposit=Math.floor(subtotal/2)+subtotal%2, due=minor(deposit+shipping);
    if(subtotal<2||peso(preview.total_amount)!==total||peso(p.total_approved_amount)!==total||peso(p.required_downpayment)!==deposit||peso(p.amount_due_now)!==due||peso(p.amount_paid)!==0||peso(p.outstanding_balance)!==total)throw Error("Bulk quote mismatch");
    return {quantity,subtotal_minor:subtotal,shipping_minor:shipping,total_minor:total,downpayment_minor:deposit,initial_due_minor:due,balance_due_minor:total-due,payment_enabled:false,button_label:"Pay Downpayment with PayPal"};
  }
  function orders(saved){
    if(!saved||saved.environment!=="sandbox")return null;
    const total=minor(saved.total_minor),due=minor(saved.initial_due_minor),paid=minor(saved.amount_paid_minor),remaining=minor(saved.outstanding_minor);
    if(due>=total||due<=0||![0,due,total].includes(paid)||total-paid!==remaining)throw Error("Unverified bulk balance");
    const status=paid===0?"Unpaid":paid===total?"Paid":"Partially Paid";
    if(saved.payment_status!==status)throw Error("Payment status mismatch");
    return {total_minor:total,amount_paid_minor:paid,outstanding_minor:remaining,payment_status:status,payment_enabled:false,button_label:status==="Paid"?null:status==="Partially Paid"?"Pay Remaining Balance":"Pay Downpayment with PayPal"};
  }
  const api=Object.freeze({checkout,orders});
  if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.JCNStudioBulkPaymentView=api;
})(typeof window!=="undefined"?window:globalThis);
