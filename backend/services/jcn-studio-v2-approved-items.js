'use strict';
const {verifyApproval} = require('./jcn-studio-v2-approval');
const {makeQuote} = require('./jcn-studio-v2-pricing');
const {OrderPolicyError} = require('./unified-order-policy');

// Preparation for the existing shared checkout adapter. Not mounted: the
// order RPC must repeat these checks under locks before consuming stock.
async function buildApprovedItems({row,customerId,version,snapshotHash,supabase,env=process.env}) {
  if (!row || !customerId || row.user_id!==customerId) throw new OrderPolicyError('Design not found for this customer.',404);
  const data=row.design_data, approval=data?.studio_approval;
  if (!verifyApproval(row,env) || version!==row.revision || snapshotHash!==data.production.sha256) {
    throw new OrderPolicyError('This exact design version has not been approved. Submit it for review.');
  }
  const quote=await makeQuote({supabase,env,input:data});
  if (quote.subtotal!==approval.subtotal || quote.unit_price!==approval.unit_price || quote.total_quantity!==approval.total_quantity) {
    throw new OrderPolicyError('Approved pricing changed. A new designer review is required.');
  }
  return quote.variants.map((variant,index)=>({
    cartKey:`studio-v2-${row.id}-${version}-${index}`,source:'studio-v2',is_customized:true,
    custom_design_request_id:row.id,approved_design_id:row.id,approved_design_version:version,
    product_id:data.product_id,model_id:data.production.model_id,title:quote.product_title,
    size:variant.size,color:variant.color,quantity:variant.quantity,price:quote.unit_price,
    production_snapshot:JSON.parse(JSON.stringify(data.production)),
    production_artwork_paths:[...data.artwork_paths],print_specifications:JSON.parse(JSON.stringify(data.prints)),
    designer_approval:JSON.parse(JSON.stringify(approval))
  }));
}
module.exports={buildApprovedItems};
