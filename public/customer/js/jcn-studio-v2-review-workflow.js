/* Uses the existing saved draft, renderer and shared designer queue. */
(() => {
  'use strict';
  const anchor = document.getElementById('jcnV2QuoteReviewButton');
  if (!anchor) return;
  const base = ['localhost','127.0.0.1'].includes(location.hostname) && location.port === '5500' ? 'http://localhost:5000' : '';
  const section = document.createElement('section');
  section.setAttribute('aria-label','Designer review');
  section.style.cssText='display:flex;flex-wrap:wrap;gap:10px;align-items:center;max-width:100%;padding:12px 0';
  const submit = document.createElement('button');
  submit.type='button'; submit.className=anchor.className; submit.textContent='Submit to Designer Review';
  const refresh = document.createElement('button');
  refresh.type='button'; refresh.className=anchor.className; refresh.textContent='Refresh Review Status';
  const status = document.createElement('p'); status.setAttribute('role','status'); status.style.cssText='flex-basis:100%;overflow-wrap:anywhere';
  status.textContent='Draft — save your design before submitting it for review.';
  section.append(submit,refresh,status); anchor.insertAdjacentElement('afterend',section);
  for (const event of ['jcn:studio-draft-change','jcn:studio-draft-restored']) {
    window.addEventListener(event,()=>{status.textContent='Draft — save your changes and refresh review status. A changed version requires a new review.';});
  }

  async function request(path, body) {
    const token=localStorage.getItem('customerToken');
    if (!token) throw new Error('Sign in to submit or check a design review.');
    const response=await fetch(base+path,{method:body?'POST':'GET',cache:'no-store',
      headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    const data=await response.json().catch(()=>({}));
    if (!response.ok || !data.success) throw new Error(data.message || 'Review could not be confirmed. Refresh status before retrying.');
    return data;
  }
  async function savedDesign() {
    const bridge=window.JCNStudioDraftBridge;
    const saved=await bridge.readForReview();
    const current=window.JCNStudioDrafts.designSnapshot(bridge.capture().design);
    if (JSON.stringify(current)!==JSON.stringify(saved.design)) throw new Error('The design has unsaved changes. Save Draft before reviewing.');
    return saved;
  }
  function show(review, revision) {
    if (!review) {status.textContent='Draft — this saved version has not been submitted.';return;}
    if (review.draft.revision!==revision) {
      status.textContent='Draft — the saved design has changed. Submit this version for a new review.';return;
    }
    status.textContent=`${review.status} · Review ${review.id}`+
      (review.designer_notes?` · ${review.designer_notes}`:'')+
      (review.approved?` · Approved total before shipping: ₱${Number(review.approval.subtotal).toFixed(2)}`:'')+
      ` · ${review.checkout_message}`;
  }
  const png = canvas => new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Unable to render PNG proof.')),'image/png'));
  const dataURL = blob => new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Artwork could not be read.'));reader.readAsDataURL(blob);});

  async function submission(saved) {
    const snapshot=window.JCNStudioV2DesignSnapshot.createSnapshot(saved);
    const images=new Map(), files=[];
    try {
      if(snapshot.artwork.length>6) throw new Error('A review supports six original images plus front and back proofs.');
      for(const asset of snapshot.artwork) {
        const original=saved.assets.get(asset.assetId);
        const image=await createImageBitmap(original);
        images.set(asset.assetId,image);
        let blob=original;
        if(original.type!=='image/png') {
          const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
          canvas.getContext('2d').drawImage(image,0,0);blob=await png(canvas);
        }
        asset.mimeType='image/png';asset.byteLength=blob.size;
        files.push({id:asset.assetId,data:await dataURL(blob)});
      }
      await document.fonts.ready;
      for(const side of ['front','back']) {
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=window.JCNStudioArtwork.resolution;
        const context=canvas.getContext('2d');
        for(const layer of snapshot.design.layers[side]) {
          if(!layer.hidden) window.JCNStudioArtwork.paint(context,layer,images.get(layer.assetId));
        }
        files.push({id:`proof-${side}`,data:await dataURL(await png(canvas))});
      }
      const review=window.JCNStudioV2ReviewPayload.createReviewPayload(snapshot,{dtf:window.JCNStudioDTF});
      // Normalize UI DTF aliases to the reviewed server format keys.
      for(const print of review.prints) snapshot.design.printing[print.zone]=print.format;
      const body={review,snapshot,assets:files};
      if(new Blob([JSON.stringify(body)]).size>7*1024*1024) throw new Error('Review upload exceeds 7 MB. Use smaller original artwork and save a new revision.');
      return body;
    } finally {for(const image of images.values()) image.close();}
  }

  async function run(action) {
    submit.disabled=refresh.disabled=true;
    try {await action();} catch(error) {status.textContent=error.message;}
    finally {submit.disabled=refresh.disabled=false;}
  }
  refresh.addEventListener('click',()=>run(async()=>{
    const saved=await savedDesign();
    const data=await request(`/api/customer/studio-v2/reviews?draft_id=${encodeURIComponent(saved.record.id)}`);
    show(data.reviews.find(row=>row.draft.revision===saved.record.revision),saved.record.revision);
  }));
  submit.addEventListener('click',()=>run(async()=>{
    status.textContent='Preparing the saved version and production proofs…';
    const saved=await savedDesign();
    const body=await submission(saved);
    // Recheck the owner and committed version immediately before sending.
    const latest=await savedDesign();
    if(latest.record.id!==saved.record.id || latest.record.revision!==saved.record.revision) throw new Error('Draft changed while preparing proofs. Submit the new saved version.');
    const data=await request('/api/customer/studio-v2/reviews',body);
    show(data.review,saved.record.revision);
  }));
})();
