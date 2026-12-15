'use strict';
const pricing=require('./jcn-support-price-help');
const normalize=v=>String(v||'').toLowerCase().trim().replace(/[\u2010-\u2015]/g,'-');
function garment(m){
  if(/\bhoodies?\b/.test(m))return 'Hoodie';
  if(/\b(sweatshirts?|crewnecks?)\b/.test(m))return 'Sweatshirt';
  if(/\bpolos?\b/.test(m))return 'Polo Shirt';
  if(/\b(t-?shirts?|tees?|shirts?)\b/.test(m))return 'T-Shirt';
  return null;
}
function other(m){return /\b(paypal|payment|bayad|cod|refund|cancel|courier|track(?:ing)?|order status|nasaan|shipping status|delivery status)\b/.test(m);}
function staff(m){return /\b(?:staff|human|agent|graphic designer|cashier|tao)\b/.test(m)&&/\b(?:talk|speak|chat|connect|transfer|kausap|makipag-usap|makipagusap|kausapin|usap)\b/.test(m);}
function design(m){return /\b(?:gawan|gumawa|generate|create|draw|make|add|move|resize|remove|change|palitan|lagyan|ilagay|suggest|recommend)\b/.test(m)&&/\b(?:design|logo|artwork|smile|smiley|emoji|graphic|shirt|t-shirt|hoodie|kulay|color)\b/.test(m);}
function previousGarment(history){
  if(!Array.isArray(history))return null;
  for(const row of history.slice(-10).reverse()){
    if(!row||!['customer','user'].includes(row.senderType||row.role||row.sender_type))continue;
    const m=normalize(row.content??row.text??row.message);
    if(other(m)||staff(m)||design(m))break;
    const g=garment(m);if(g)return g;
  }
  return null;
}
function inquiry(message,history){
  const m=normalize(message);if(!m)return null;
  if(staff(m))return {kind:'staff'};
  if(other(m))return null;
  const explicit=garment(m),category=explicit||previousGarment(history);
  const p=pricing.intent(m);
  if((design(m)||/\b(?:design ideas?|design concepts?|artwork ideas?)\b/.test(m))&&!p)return {kind:'studio'};
  const qtyMatch=m.match(/\b(\d{1,4})\s*(?:pcs?\b|pieces?\b|piraso\b)/);
  const quantity=qtyMatch?Number(qtyMatch[1]):null;
  const colorAsk=/\b(?:kulay|colou?rs?)\b/.test(m)||/\b(?:available|may|meron)\b.*\b(?:black|white|navy|red|blue|green|yellow|itim|puti|pula|asul)\b/.test(m);
  const sizeAsk=/\b(?:sizes?|sukat)\b/.test(m)||/\b(?:available|may|meron)\b.*\b(?:xs|s|m|l|xl|xxl|xxxl|2xl|3xl)\b/.test(m);
  if(p||quantity!==null||(explicit&&/\b(?:paano kung|what about|how about|naman)\b/.test(m))){
    if(quantity!==null&&(quantity<1||quantity>1000))return {kind:'clarify',reply:'Please enter a quantity between 1 and 1000 pieces for a catalog-only estimate.'};
    if(!category&&quantity!==null)return {kind:'clarify',reply:'Anong garment po ang gusto ninyo para ma-estimate ang quantity?'};
    return {kind:'price',category,quantity,priceIntent:p};
  }
  if(colorAsk||sizeAsk)return category?{kind:'options',category,colorAsk,sizeAsk}:{kind:'clarify',reply:'Anong garment po ang gusto ninyong i-check para sa kulay o size?'};
  return null;
}
function arr(v){if(Array.isArray(v))return v;try{const p=JSON.parse(v);return Array.isArray(p)?p:[];}catch{return [];}}
function clean(v){return typeof v==='string'?v.trim().replace(/[\r\n\t]/g,' ').slice(0,100):'';}
function unique(a){return [...new Set(a.filter(Boolean))].slice(0,20);}
const response=(category,reply)=>({success:true,mode:'catalog',category,reply});
async function getInquiryReply({message,history,supabase,env=process.env,price}){
  if(!pricing.allowed(env,supabase))return null;
  const r=inquiry(message,history);if(!r)return null;
  if(r.kind==='staff')return response('general','You can continue here for staff assistance. If the shop is in hybrid mode, an available staff member may accept a queued inquiry after the first AI reply; otherwise AI can continue. I cannot confirm a staff member is available or that a handover has been accepted yet.');
  if(r.kind==='studio')return response('customization','Para gumawa o mag-edit ng design, buksan po ang Customization module. Dito sa Smart Support, makakatulong ako sa product, price, payment, order at printing inquiries.');
  if(r.kind==='clarify')return response('general',r.reply);
  if(r.kind==='price'&&r.quantity===null){
    const original=String(message);
    // Explicit price/budget conditions remain intact; add only trusted garment hint.
    const m=(r.priceIntent?original:original+' price')+(!garment(normalize(original))&&r.category?' '+r.category:'');
    return pricing.getPriceReply({message:m,supabase,env,price});
  }
  try{
    const options=r.kind==='options';
    const fields=options?'id,title,category,colors,sizes':'id,title,category,price,sale_percent,sale_end';
    const {data,error}=await supabase.from('products').select(fields).order('id').limit(200).abortSignal(AbortSignal.timeout(5000));
    if(error||!Array.isArray(data))throw Error('catalog unavailable');
    const rows=data.filter(p=>p&&clean(p.title)&&String(p.category).toLowerCase()===r.category.toLowerCase());
    if(options){
      const lines=rows.slice(0,6).map(p=>{const colors=unique(arr(p.colors).map(clean));const sizes=unique(arr(p.sizes).map(s=>clean(typeof s==='string'?s:s?.size)));return clean(p.title)+': '+[r.colorAsk?'Listed colors: '+(colors.join(', ')||'not specified'):null,r.sizeAsk?'Listed sizes: '+(sizes.join(', ')||'not specified'):null].filter(Boolean).join('; ');});
      return response('recommendation',lines.length?[`Listed ${r.category} options in the checked catalog:`,...lines,'These are catalog options, not confirmed stock or size/color combinations. Check Shop Products or ask staff to verify availability.'].join('\n'):`No ${r.category} options could be verified in the checked catalog.`);
    }
    const amounts=rows.map(p=>({title:clean(p.title),amount:price(p)})).filter(p=>Number.isFinite(p.amount)&&p.amount>=0&&p.amount<=1000000).filter(p=>!r.priceIntent||r.priceIntent.budget===null||(r.priceIntent.exclusive?p.amount<r.priceIntent.budget:p.amount<=r.priceIntent.budget)).sort((a,b)=>a.amount-b.amount||a.title.localeCompare(b.title)).slice(0,4);
    if(!amounts.length)return response('pricing','No matching catalog prices could be verified for that garment and budget.');
    return response('pricing',[`Catalog-only estimate for ${r.quantity} ${r.category} piece(s):`,...amounts.map(p=>`${p.title}: PHP ${p.amount.toFixed(2)} x ${r.quantity} = PHP ${(Math.round(p.amount*100)*r.quantity/100).toFixed(2)}`),'This is a simple catalog-price subtotal, not a confirmed custom/bulk quote. Printing, bulk discounts, delivery, stock and any downpayment are verified in Customization and Checkout.'].join('\n'));
  }catch{return response('general','Sorry po, I cannot verify the catalog right now. Please check Shop Products or ask staff.');}
}
module.exports={inquiry,previousGarment,getInquiryReply};
