'use strict';
const {checkStagingEnvironment} = require('./jcn-studio-v2-review-wiring');
const {makeQuote,validateDatabaseProduct} = require('./jcn-studio-v2-pricing');
const garments = require('../../customer/js/jcn-studio-v2-garments');
const {createHash,createHmac,timingSafeEqual} = require('node:crypto');

const fail = message => Object.assign(new Error(message), {status:409});
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function productionDigest(production) {
  const {sha256, ...content} = production || {};
  return createHash('sha256').update(canonical(content)).digest('hex');
}

function approvalSignature(row, approval, env) {
  if (!env.JWT_SECRET) throw fail('Server approval signing is unavailable.');
  const {signature,...fields}=approval;
  return createHmac('sha256',env.JWT_SECRET).update('jcn-studio-v2-approval-v1\n'+row.id+'\n'+row.user_id+'\n'+canonical(fields)).digest('hex');
}
function verifyApproval(row,env=process.env) {
  const approval=row.design_data?.studio_approval, production=row.design_data?.production;
  if (row.status!=='Finalized' || !approval || approval.version!==row.revision ||
      approval.snapshot_sha256!==production?.sha256 || !production?.sha256 ||
      productionDigest(production)!==production.sha256 || !/^[a-f0-9]{64}$/.test(approval.signature || '')) return false;
  const data=row.design_data, snapshot=production.snapshot;
  if (!snapshot || snapshot.customerId!==row.user_id || snapshot.garment?.productId!==data.product_id ||
      snapshot.draft?.id!==data.local_draft?.id || snapshot.draft?.revision!==approval.draft_revision ||
      data.local_draft?.revision!==approval.draft_revision ||
      canonical(snapshot.garment.variants)!==canonical(data.variants) ||
      canonical(snapshot.printing)!==canonical(data.prints) || !Array.isArray(data.artwork_paths) ||
      createHash('sha256').update(canonical(data.artwork_paths)).digest('hex')!==approval.artwork_paths_sha256) return false;
  try {return timingSafeEqual(Buffer.from(approval.signature,'hex'),Buffer.from(approvalSignature(row,approval,env),'hex'));}
  catch {return false;}
}

// Called only after existing staff authentication, designer role authorization
// and revision checks. The existing CAS update remains the commit authority.
async function prepareStudioReview({supabase,env = process.env,row,staff,status,notes,expectedSubtotal,rejected = false}) {
  if (env.JCN_STUDIO_V2_WORKFLOW_ENABLED !== 'true') throw Object.assign(new Error('Studio V2 review is not enabled yet.'),{status:503});
  checkStagingEnvironment(env);
  const original = row.design_data;
  if (original?.source !== 'studio-v2') throw fail('A Studio V2 review is required.');
  if (row.status === 'Finalized') throw fail('Approved designs are immutable. Submit a new customer revision.');
  const design_data = JSON.parse(JSON.stringify(original));
  delete design_data.studio_approval;
  design_data.review_decision = rejected ? 'Rejected' : null;
  if (rejected && !String(notes || '').trim()) throw fail('Provide a reason for rejecting this design.');
  if (status === 'Finalized') {
    const production = original.production;
    if (!production?.snapshot || !production?.model_id || !production?.sha256 ||
        productionDigest(production) !== production.sha256) throw fail('The immutable production snapshot is missing or invalid. Request a new submission.');
    const databaseMode = String(
      env.JCN_STUDIO_V2_DB_CONFIG_ENABLED || ''
    ).trim().toLowerCase() === 'true';

    let model;

    if (databaseMode) {
      const {data:product,error:productError} =
        await supabase
          .from('products')
          .select('id,category')
          .eq('id',original.product_id)
          .maybeSingle();

      if (
        productError ||
        !product ||
        String(product.id) !== original.product_id ||
        !garments.canonicalCategory(product.category)
      ) {
        throw fail('Garment verification unavailable.');
      }

      model = await validateDatabaseProduct({
        supabase,
        product
      });

    } else {
      model = garments.forProduct(
        garments.readProductAssignments(
          env.JCN_STUDIO_GARMENT_MODELS
        ),
        original.product_id,
        'T-Shirt'
      );
    }
    if (!model || model.id!==production.model_id) throw fail('Garment model assignment changed. Request a new submission.');
    const {data:key,error} = await supabase.from('jcn_studio_v2_review_keys').select('payload_snapshot')
      .eq('request_id',row.id).eq('customer_id',row.user_id).maybeSingle();
    const committed = key?.payload_snapshot?.design_data;
    if (error || !committed || canonical(committed.production) !== canonical(production) ||
        canonical(committed.variants) !== canonical(original.variants) ||
        canonical(committed.prints) !== canonical(original.prints) ||
        canonical(committed.artwork_paths) !== canonical(original.artwork_paths) ||
        committed.product_id !== original.product_id) throw fail('The submission does not match its committed production snapshot.');
    const quote = await makeQuote({supabase,env,input:original});
    if (typeof expectedSubtotal !== 'number' || expectedSubtotal !== quote.subtotal) throw fail('The final price changed or has not been reviewed. Refresh the review quote.');
    if (!staff?.id) throw fail('Authenticated designer identity is required.');
    design_data.studio_approval = {
      version:row.revision + 1, draft_revision:original.local_draft.revision,
      snapshot_sha256:production.sha256, approved_by:staff.id,
      artwork_paths_sha256:createHash('sha256').update(canonical(original.artwork_paths)).digest('hex'),
      approved_at:new Date().toISOString(), currency:'PHP',
      garment_unit_price:quote.garment_unit_price, print_unit_price:quote.print_unit_price,
      design_charge:0, unit_price:quote.unit_price, subtotal:quote.subtotal,
      total_quantity:quote.total_quantity
    };
    design_data.studio_approval.signature=approvalSignature(row,design_data.studio_approval,env);
  }
  return {design_data};
}

module.exports = {prepareStudioReview,productionDigest,verifyApproval};
