"use strict";
const MAIN="https://wxnhqntrydzzwzwrqghk.supabase.co";
const norm=v=>String(v||"").trim().replace(/\/+$/, "");
function allowed(env,db){
  return env.JCN_SMART_SUPPORT_MAIN_LOCAL_PRICE_ENABLED==="true" &&
    env.JCN_SMART_SUPPORT_MAIN_LOCAL_SCHEDULER_ENABLED==="true" &&
    env.JCN_SMART_SUPPORT_API_ENABLED==="true" && env.NODE_ENV==="development" &&
    env.JCN_STUDIO_V2_REVIEW_ENV==="normal-local" && ["5000","5500"].includes(env.PORT) &&
    ["VERCEL","VERCEL_ENV","VERCEL_TARGET_ENV","VERCEL_URL","AWS_LAMBDA_FUNCTION_NAME"].every(k=>!env[k]) &&
    norm(env.SUPABASE_URL)===MAIN && norm(env.JCN_STUDIO_V2_MAIN_SUPABASE_URL)===MAIN &&
    norm(db?.supabaseUrl)===MAIN;
}
function intent(message){
  const m=String(message||"").toLowerCase().replace(/[\u2010-\u2015]/g,"-");
  const category=/\bhoodies?\b/.test(m)?"Hoodie":/\b(sweatshirts?|crewnecks?)\b/.test(m)?"Sweatshirt":/\bpolos?\b/.test(m)?"Polo Shirt":/\b(t-?shirts?|tees?|shirts?)\b/.test(m)?"T-Shirt":null;
  if (/\b(track(?:ing)?|refund|cancel|courier|paypal|payment|bayad|cod)\b/.test(m)) return null;
  const pricing=/\b(price|prices|pricing|cost|costs|presyo|magkano|how\s+much|quotation|quote|estimated?\s+(?:total|price)|estimate|budget|rates?)\b/.test(m);
  if (/\b(shipping|delivery)\b/.test(m) && !category) return null;
  const bound=m.match(/\b(under|below|less\s+than|up\s+to|at\s+most|maximum|max|hanggang|budget(?:\s+of)?)\s*(?:[:=]\s*)?(?:php\s*|\u20b1\s*|p\s*)?(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.,])\s*(pesos?|php)?\b/i);
  const budget=bound?Number(bound[2].replace(/,/g,"")):null;
  const nonMoneyUnit=bound && /^\s*(?:cm|mm|kg|pcs?|pieces?|inches?)\b/i.test(m.slice(bound.index+bound[0].length));
  const validBudget=!nonMoneyUnit&&Number.isFinite(budget)&&budget>=0&&budget<=1000000&&(category||pricing||bound[3]||/\u20b1|\bphp\b/.test(m));
  if(!pricing&&!validBudget)return null;
  return {category,budget:validBudget?budget:null,exclusive:validBudget&&/^(under|below|less)/.test(bound[1])};
}
async function getPriceReply({message,supabase,env=process.env,price}){
  const request=intent(message);
  if(!request || !allowed(env,supabase))return null;
  const unavailable={success:true,mode:"catalog",category:"pricing",reply:"Sorry po, I cannot verify the catalog prices right now. Please check Shop Products or request a quote in Customization."};
  try{
    const {data,error}=await supabase.from("products").select("id,title,category,price,sale_percent,sale_end").order("id").limit(200).abortSignal(AbortSignal.timeout(5000));
    if(error || !Array.isArray(data))return unavailable;
    const rows=data.filter(p=>p && typeof p.title==="string" && p.title.trim() && (!request.category || String(p.category).toLowerCase()===request.category.toLowerCase())).map(p=>({title:p.title.trim().replace(/[\r\n\t]/g," ").slice(0,100),category:String(p.category||""),amount:price(p)})).filter(p=>Number.isFinite(p.amount)&&p.amount>=0).sort((a,b)=>a.amount-b.amount||a.title.localeCompare(b.title));
    const filtered=rows.filter(p=>request.budget===null || (request.exclusive?p.amount<request.budget:p.amount<=request.budget));
    const seen=new Set();
    const examples=request.category?filtered.slice(0,4):filtered.filter(p=>{if(seen.has(p.category))return false;seen.add(p.category);return true;}).slice(0,4);
    if(!examples.length && request.budget!==null)return {success:true,mode:"catalog",category:"pricing",reply:"No matching catalog price found within the requested per-item budget in the checked catalog. Try a different budget or garment. Printing, stock and delivery must be confirmed separately."};
    if(!examples.length)return {success:true,mode:"catalog",category:"pricing",reply:"Wala po akong ma-verify na catalog price for that garment right now. Please check Shop Products or choose a garment in Customization."};
    const lines=examples.map(p=>`${p.title}: PHP ${p.amount.toFixed(2)}`);
    return {success:true,mode:"catalog",category:"pricing",reply:[request.budget===null?"Here are current catalog garment price examples:":`Catalog price examples ${request.exclusive?"below":"up to"} PHP ${request.budget.toFixed(2)} per item:`,...lines,"Listed catalog prices, not a final customized quote. Confirm included printing, additional print charges, quantity and delivery in Customization. Stock is checked separately.","Anong garment, size, quantity, at print placement ang gusto ninyo?"].join("\n")};
  }catch{return unavailable;}
}
module.exports={allowed,intent,getPriceReply};
