// JCN Personal Fit Studio 2.0 — focused step workspace layout.
// Presentation-only DOM relocation. Product, BodyFit preview, artwork, and order state
// remain owned by their existing controllers; no checkout or database mutation.
(() => {
  const $ = id => document.getElementById(id);
  const editor = $('editorPanel');
  const center = document.querySelector('.center-panel');
  const header = document.querySelector('.site-header');
  const guidance = $('bottomGuidance');
  const summary = document.querySelector('.order-panel');
  if (!editor || !center || !header || !guidance || !summary) return;

  const required = ['shirtPanel', 'designPanel', 'reviewPanel', 'designStage'];
  if (required.some(id => !$(id))) {
    console.warn('JCN focus workspace: a required stage is missing; original layout retained.');
    return;
  }

  const focus = document.createElement('div');
  focus.className = 'jcn-focus-main';
  focus.id = 'jcnFocusMain';
  const work = document.createElement('section');
  work.className = 'jcn-focus-content';
  work.setAttribute('aria-label', 'Current customization step');
  const preview = document.createElement('section');
  preview.className = 'jcn-focus-preview';
  preview.setAttribute('aria-label', 'Clothing and fit preview');
  focus.append(work, preview);

  // Move the original, functioning nodes. Do not clone: existing event handlers,
  // selection state, and element IDs must remain the same.
  for (const id of ['shirtPanel','reviewPanel']) {
    work.append($(id));
  }
  preview.append($('designStage'));
  center.insertBefore(focus, guidance);

  // Product hero stays visible even when the long catalog chooser is collapsed.
  const shirtPanel=$('shirtPanel');
  const hero=document.createElement('div');
  hero.className='jcn-focus-product-hero';
  hero.id='jcnFocusProductHero';
  const handleImageError=image=>{
    if(!image)return;
    image.addEventListener('error',()=>{image.hidden=true;});
  };
  const heroImage=document.createElement('img');
  heroImage.hidden=true;
  heroImage.alt='';
  handleImageError(heroImage);
  handleImageError($('summaryImage'));
  const heroInfo=document.createElement('div');
  heroInfo.className='jcn-focus-product-info';
  const heroKicker=document.createElement('small');
  heroKicker.textContent='CURRENT APPAREL';
  const heroTitle=document.createElement('strong');
  heroTitle.textContent='Choose an apparel';
  const heroDetails=document.createElement('span');
  heroDetails.textContent='Select an available JCN product to begin.';
  const heroPrice=document.createElement('b');
  heroPrice.textContent='Base price not selected';
  const heroChange=document.createElement('button');
  heroChange.type='button';
  heroChange.textContent='Change Apparel';
  heroChange.className='jcn-focus-change-apparel';
  heroChange.addEventListener('click',()=>{
    window.JCNStudioPhase1OpenCatalog?.();
  });
  heroInfo.append(heroKicker,heroTitle,heroDetails,heroPrice,heroChange);
  hero.append(heroImage,heroInfo);
  const heroAnchor=shirtPanel?.querySelector('.section-title-row');
  if(heroAnchor)heroAnchor.after(hero);
  const stage=$('designStage');
  const photo=$('jcnShirtPhoto');
  const shirtViews = {
    garment: $('jcnViewShirtGarment'),
    avatar: $('jcnViewShirtAvatar'),
    photo: $('jcnViewProductPhoto')
  };
  let preferredShirtView;
  let shirtProductId;
  function updateShirtView(selected) {
    const view = preferredShirtView ?? (selected?.model ? 'garment' : 'photo');
    stage.dataset.jcnShirtView = view;
    stage.dataset.jcnShirtPhoto = String(view === 'photo');
    for (const [name, button] of Object.entries(shirtViews)) {
      if (!button) continue;
      button.disabled = name === 'photo' ? !selected?.image : !selected?.model;
      button.setAttribute('aria-pressed', String(view === name));
    }
    const engine = window.JCNStudio3D;
    const framing = view === 'garment' ? 'shirt' : 'full';
    if (view !== 'photo' && engine && engine.framing() !== framing) engine.setMode('3d', framing);
  }
  for (const [view, button] of Object.entries(shirtViews)) {
    button?.addEventListener('click', () => {
      preferredShirtView = view;
      updateShirtView(window.JCNStudio3DBridge?.selection());
    });
  }
  const photoUnavailable=$('jcnShirtPhotoUnavailable');
  photo?.addEventListener('error',()=>{
    photo.hidden=true;
    if(photoUnavailable)photoUnavailable.hidden=false;
  });
  function updateHero(){
    const selected=window.JCNStudio3DBridge?.selection?.();
    if (shirtProductId !== selected?.id) {
      shirtProductId = selected?.id;
      preferredShirtView = undefined;
    }
    if (document.body.dataset.jcnFocusStep === 'shirt') updateShirtView(selected);
    if(photo){
      const image=selected?.image || '';
      if((photo.getAttribute('src') || '')!==image){
        photo.hidden=!image;
        if(image)photo.src=image;
        else photo.removeAttribute('src');
      }
      if (photoUnavailable) {
        photoUnavailable.hidden = !photo.hidden;
        photoUnavailable.textContent = selected ? 'Catalog photo unavailable.' : 'Choose a garment to see its preview.';
      }
      photo.alt=selected?.name||'';
    }
    if(!selected){
      heroChange.textContent='Choose Apparel';
      heroImage.hidden=true;
      heroImage.removeAttribute('src');
      heroTitle.textContent='Choose an apparel';
      heroDetails.textContent='Select an available JCN garment.';
      heroPrice.textContent='Base price not selected';
      return;
    }
    heroChange.textContent='Change Apparel';
    heroTitle.textContent=selected.name||'Selected JCN garment';
    // Preview size/color are not yet ordered. Actual purchase variants are added below.
    heroDetails.textContent=[selected.category,'Preview: '+selected.size+' / '+selected.color,selected.model?'':'3D unavailable'].filter(Boolean).join(' · ');
    const image=selected.image || '';
    if((heroImage.getAttribute('src') || '')!==image){
      heroImage.hidden=!image;
      if(image)heroImage.src=image;
      else heroImage.removeAttribute('src');
    }
    heroPrice.textContent=$('basePrice')?.textContent||'Price pending';
  }
  window.addEventListener('jcn:studio3d-selection',updateHero);
  updateHero();

  const intro = document.createElement('div');
  intro.className = 'jcn-focus-step-intro';
  intro.innerHTML = '<span>YOUR WORKFLOW</span><strong>Personal Fit Studio</strong><small>Make one decision at a time.</small>';
  const stepList = editor.querySelector('.steps-list');
  if (stepList) editor.insertBefore(intro, stepList);

  const contextual = document.createElement('div');
  contextual.className = 'jcn-focus-preview-label';
  contextual.id = 'jcnFocusPreviewLabel';
  preview.prepend(contextual);

  const basket = document.createElement('button');
  basket.type = 'button';
  basket.className = 'jcn-focus-summary-toggle';
  basket.id = 'jcnFocusSummaryToggle';
  basket.setAttribute('aria-controls','jcnFocusSummary');
  basket.setAttribute('aria-expanded','false');
  basket.textContent = 'Summary · 0';
  const actions = header.querySelector('.header-actions');
  if (actions) actions.prepend(basket);
  summary.id = 'jcnFocusSummary';
  const summaryHome=summary.parentNode;
  const reviewPanel=$('reviewPanel');
  const close = document.createElement('button');
  close.type='button';close.className='jcn-focus-summary-close';
  close.setAttribute('aria-label','Close order summary');
  close.textContent='Close ×';
  summary.prepend(close);
  const veil = document.createElement('div');
  veil.className='jcn-focus-summary-veil';
  veil.hidden=true;
  document.body.append(veil);

  const background=[editor,center,header,$('appNav')].filter(Boolean);
  function closeSummary() {
    for(const panel of background)panel.inert=false;
    summary.removeAttribute('aria-modal');
    summary.removeAttribute('role');
    document.body.classList.remove('jcn-focus-show-summary');
    basket.setAttribute('aria-expanded','false');
    veil.hidden=true;
  }
  function openSummary() {
    for(const panel of background)panel.inert=true;
    summary.setAttribute('aria-modal','true');
    summary.setAttribute('role','dialog');
    document.body.classList.add('jcn-focus-show-summary');
    basket.setAttribute('aria-expanded','true');
    veil.hidden=false;
    close.focus();
  }
  basket.addEventListener('click',()=>{
    if(document.body.classList.contains('jcn-focus-show-summary')) closeSummary();
    else openSummary();
  });
  close.addEventListener('click',()=>{closeSummary();basket.focus();});
  veil.addEventListener('click',()=>{closeSummary();basket.focus();});
  const summaryBreakpoint=window.matchMedia?.('(max-width:1250px)');
  summaryBreakpoint?.addEventListener('change',event=>{if(!event.matches)closeSummary();});
  document.addEventListener('keydown',event=>{
    if(!document.body.classList.contains('jcn-focus-show-summary'))return;
    if(event.key==='Escape'){
      event.preventDefault();closeSummary();basket.focus();
    } else if(event.key==='Tab'){
      const nodes=[...summary.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled)')]
        .filter(node=>node.getClientRects().length);
      const boundary=event.shiftKey?nodes[0]:nodes.at(-1);
      if(document.activeElement===boundary){
        event.preventDefault();(event.shiftKey?nodes.at(-1):nodes[0])?.focus();
      }
    }
  });

  // Reuse existing navigation and event dispatch. No second step-controller state.
  const names = {
    shirt: {name:'01 / SHIRT & SIZE',title:'Choose your garment',helper:'Select sizes and colors, then validate availability.'},
    design: {name:'02 / DESIGN',title:'Design workspace',helper:''},
    review: {name:'03 / REVIEW',title:'Review your design',helper:'Check the artwork and confirmed garment selection.'}
  };
  const top = document.createElement('div');
  top.className='jcn-focus-workspace-head';
  top.innerHTML='<div><span id="jcnFocusStepTag"></span><h1 id="jcnFocusStepTitle" tabindex="-1"></h1><p id="jcnFocusStepHelper"></p></div>';
  center.prepend(top);

  const hideInside = editor.querySelector('.editor-intro');
  if (hideInside) hideInside.setAttribute('data-jcn-focus-hidden','true');

  function showStep(step) {
    const key = Object.hasOwn(names,step) ? step : 'shirt';
    const item = names[key];
    const previous=document.body.dataset.jcnFocusStep;
    document.body.dataset.jcnFocusStep = key;
    summary.hidden=key==='design';
    basket.hidden=key==='design' || key==='review';
    close.hidden=key==='review';
    if(key==='review')reviewPanel.prepend(summary);
    else if(previous==='review')summaryHome.append(summary);
    focus.dataset.jcnFocusStep = key;
    if (key === 'shirt') updateShirtView(window.JCNStudio3DBridge?.selection());
    $('jcnFocusStepTag').textContent=item.name;
    $('jcnFocusStepTitle').textContent=item.title;
    $('jcnFocusStepHelper').textContent=item.helper;
    $('jcnFocusStepHelper').hidden=!item.helper;
    contextual.textContent='GARMENT PREVIEW · AVATAR TRY-ON';
    contextual.hidden=key==='design' || key==='review';
    closeSummary();
    if (typeof work.scrollTo === 'function') work.scrollTo({top:0,behavior:'instant'});
    else work.scrollTop=0;
    if (typeof center.scrollTo === 'function') center.scrollTo({top:0,behavior:'instant'});
    if(previous && previous!==key){
      window.scrollTo?.(0,0);
      $('jcnFocusStepTitle').focus();
    }
  }

  window.addEventListener('jcn:studio3d-step',event=>showStep(event.detail?.step));

  // Do not let direct clicking of the progress rail bypass selection validation.
  // Navigate back to Shirt instead of silently accepting an incomplete order.
  document.addEventListener('click',event=>{
    const target=event.target.closest('.step-card[data-step]');
    if(!target || target.dataset.step==='shirt')return;
    if(window.JCNStudioPhase1State?.canContinue?.())return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const status=$('jcnV2Status');
    if(status){
      status.textContent='Please choose shirt variants and validate garment availability before continuing.';
      status.dataset.type='error';
    }
    const shirtButton=document.querySelector('.step-card[data-step="shirt"]');
    if(shirtButton && !shirtButton.classList.contains('active'))shirtButton.click();
    const selector=$('jcnV2Add');
    if(selector && typeof selector.scrollIntoView==='function')
      selector.scrollIntoView({block:'nearest',behavior:'smooth'});
  },true);

  const selected=document.querySelector('.step-card.active');
  showStep(selected?.dataset.step||'shirt');
  document.body.classList.add('jcn-focused-studio');

  // Phase 1 clearly separates preview functionality from real checkout.
  if ($('reviewButton')) {
    $('reviewButton').disabled=true;
    $('reviewButton').title='Studio checkout requires an approved print quote and the exact approved proof.';
  }
})();
