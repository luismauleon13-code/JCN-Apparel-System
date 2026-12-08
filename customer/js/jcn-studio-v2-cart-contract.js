// Non-purchasable preparation only. No cart writes, asset uploads or payment calls.
(() => {
  const blockers=Object.freeze([
    'A customer-owned durable design revision and production assets are required.',
    'A server quote must cover every variant, approved DTF placement and final print price.',
    'Artwork approval must identify that exact design revision and quote.',
    'A Studio cart endpoint must revalidate ownership, stock, prices and approval at checkout.'
  ]);
  function prepare(saved) {
    if(!saved?.record?.id || !Number.isInteger(saved.record.revision) || !saved.design?.productId ||
      !saved.design.variants?.length)throw new Error('Save a garment with variants before preparing a cart review.');
    const design=JSON.parse(JSON.stringify(saved.design));
    return {version:1,source:'studio-v2',purchasable:false,checkoutReady:false,
      localDraft:{id:saved.record.id,revision:saved.record.revision},
      productId:design.productId,variants:design.variants.map(({size,color,quantity})=>({size,color,quantity})),
      printing:design.printing,blockers:[...blockers]};
  }
  const contract=Object.freeze({prepare,blockers});
  if(typeof module==='object' && module.exports)module.exports=contract;
  else {
    window.JCNStudioCartContract=contract;
    window.JCNStudioDraftBridge.prepareCartReview=async()=>prepare(await window.JCNStudioDraftBridge.readForReview());
  }
})();
