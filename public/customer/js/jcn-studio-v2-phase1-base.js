// JCN Personal Fit Studio 2.0 standalone workflow and shared artwork state.
(() => {
  // =========================================================
  // 01. SHARED HELPERS AND REAL PRODUCT CATALOG
  // =========================================================
  const $ = id => document.getElementById(id);
  const artwork = window.JCNStudioArtwork;
  const garmentRegistry = window.JCNStudioGarments;
  const money = value => value == null
    ? 'To be priced'
    : new Intl.NumberFormat('en-PH', {
        style: 'currency',
        currency: 'PHP'
      }).format(value);

  const categories = ['All', ...garmentRegistry.categories];
  const shopProduct = new URLSearchParams(location.search).get('product');

  // Unified same-origin API for localhost and Vercel.
const API_BASE = "";

const CATALOG_URL = `${API_BASE}/api/customer/studio/catalog`;

  // Catalog rows are supplied exclusively by the backend, not demo data.
  let products = [];
  let catalogRequest = null;
  let catalogLoading = true;
  let catalogError = null;
  let catalogDiagnostics = { received: 0, rejected: [], missingModels: [] };

  function safeImage(value) {
    const raw = String(value || '').trim();
    if (!raw || raw.startsWith('//')) return '';
    try {
      const url = new URL(raw, location.href);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      // On remote pages, images must be HTTPS or same-origin HTTP.
      if (url.protocol !== 'https:' && url.origin !== location.origin &&
          !(IS_LOCAL_LIVE_SERVER && ['localhost', '127.0.0.1'].includes(url.hostname))) {
        return '';
      }
      return url.href;
    } catch {
      return '';
    }
  }

  function normalizeProduct(row) {
    const category = garmentRegistry.canonicalCategory(row?.category);
    const id = String(row?.id || '');
    if (!id || !category) return { reason: 'Missing ID or unsupported category', id };

    const colors = Array.isArray(row.colors)
      ? [...new Set(row.colors.map(value => String(value).trim()).filter(Boolean))]
      : [];
    const sizeEntries = Array.isArray(row.sizes) ? row.sizes : [];
    const sizeStock = {};
    for (const entry of sizeEntries) {
      const size = String(typeof entry === 'string' ? entry : entry?.size || '').trim();
      const quantity = Number(typeof entry === 'string' ? 0 : entry?.qty);
      if (!size) continue;
      sizeStock[size] = Math.max(0, Number.isFinite(quantity) ? Math.floor(quantity) : 0);
    }

    const sizes = Object.keys(sizeStock).filter(size => sizeStock[size] > 0);
    const price = Number(row.base_price ?? row.price);
    if (!sizes.length || !colors.length || !Number.isFinite(price) || price < 0) {
      return { reason: 'Missing available size, color, or valid price', id };
    }

    // Do not hide real, stock-verified products just because a GLB assignment
    // is missing. The existing Studio renderer can display an unavailable
    // model note; production checkout remains separately blocked.
    const model = garmentRegistry.resolve(row.studio_model_id, category, id);
    return {
      product: {
        id,
        category,
        model: model || null,
        name: String(row.title || 'Untitled apparel'),
        desc: String(row.description || '').slice(0, 250),
        base: price,
        image: safeImage(row.image || row.product_image),
        colors,
        sizes,
        sizeStock
      },
      missingModel: !model
    };
  }

  async function fetchCatalog() {
    const response = await fetch(CATALOG_URL, {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    const contentType = response.headers?.get?.('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`Catalog returned HTTP ${response.status} instead of JSON. Check the API server at ${CATALOG_URL}.`);
    }
    const data = await response.json();
    if (!response.ok || data.success !== true || !Array.isArray(data.products)) {
      throw new Error(data.message || `Catalog request failed (HTTP ${response.status}).`);
    }
    return data.products;
  }

  async function loadCatalog(selectDefault = true) {
    catalogLoading = true;
    catalogError = null;
    renderCatalog();

    try {
      catalogRequest = fetchCatalog();
      const rows = await catalogRequest;
      const normalized = rows.map(normalizeProduct);
      products = normalized.filter(entry => entry.product).map(entry => entry.product);
      catalogDiagnostics = {
        received: rows.length,
        rejected: normalized.filter(entry => !entry.product).map(entry => entry),
        missingModels: normalized.filter(entry => entry.missingModel).map(entry => entry.product.name)
      };
      catalogLoading = false;
      if (catalogDiagnostics.rejected.length || catalogDiagnostics.missingModels.length) {
        console.warn('JCN Studio catalog normalization:', catalogDiagnostics);
      }

      if (!selectDefault) {
        renderCatalog();
        return;
      }
      if (!products.length) {
        resetProductUI();
        renderCatalog();
        showToast(rows.length
          ? 'Apparel received, but sizes, colors, or prices need review.'
          : 'There are no products available to customize right now.');
        return;
      }

      const selected = state.product ?? shopProduct;
      const match = products.find(product => product.id === selected);
      if (shopProduct && !state.product && !match) {
        resetProductUI();
        renderCatalog();
        showToast('This product is no longer available for customization. Choose another garment.');
        return;
      }
      selectProduct(match?.id ?? products[0].id);
    } catch (error) {
      catalogLoading = false;
      catalogError = 'Could not load products. Refresh the page to try again.';
      products = [];
      if (selectDefault) resetProductUI();
      renderCatalog();
      console.error('JCN Studio catalog request:', CATALOG_URL, error);
    }
  }

  const state = {
    step:'shirt', category:'All', product:null, size:'M', color:'White', placement:'front', angle:'back', qty:1,
    fitMethod:$('bodyFitModeUpper')?'auto':'manual', fitPreference:'Regular', manual:{}, layers:{front:[], back:[]}, selectedId:null, nextId:1
  };
  // Read-only app bridge: GLB renderer reads selected apparel and design layers.
  // No Supabase secrets or editing state are exposed.
  window.JCNStudio3DBridge = {
    artwork,
    catalog: () => catalogRequest,
    selection: () => {
      const p = currentProduct();
      if(!p)return null;
      const variants=state.step==='review' ? window.JCNStudioPhase1State?.snapshot().variants : null;
      const variant=variants?.find(item=>item.size===state.size && item.color===state.color) ?? variants?.[0];
      return {id:p.id,category:p.category,name:p.name,color:variant?.color ?? state.color,size:variant?.size ?? state.size,
        image:p.image,model:p.model,modelId:p.model?.id ?? null,fit:p.model?.fit ?? null};
    },
    layers: () => ({ front:[...state.layers.front],back:[...state.layers.back] }),
    imageUrl: id => artImages.get(id)?.url || null,
    view: () => state.angle,
    step: () => state.step
  };
  const emit3D = (type, detail) => window.dispatchEvent(new CustomEvent('jcn:studio3d-'+type, {detail}));
  const artImages = new Map();
  const notifyDraft = () => window.dispatchEvent(new Event('jcn:studio-draft-change'));
  let unavailableDraftProduct = null;
  let draftPresentation = $('jcnViewSplit') ? 'split' : 'garment';
  const dtf = window.JCNStudioDTF;
  let printing = dtf?.selection();
  const undoStack = [], redoStack = [];
  let designRevision=0;
  let toastTimer = null, activeTransform = null;
  let dockOpen=false;
  let dockSection="textAccordion";
  let dockTrigger;
  let designView={angle:'front',mode:'3d',framing:'shirt'};
  let editSide='front';
  let shapePaletteColor='#eac35c';
  let inspectorExpanded=false;
  let adjustment=null;
  const dockTools=document.querySelectorAll('[data-dock-section]');
  const inspectLayer=$('jcnInspectLayer');
  function setDockOpen(open) {
    dockOpen=open;
    const visible=open && state.step==='design';
    $('designStage').classList.toggle('dock-open',visible);
    $('designStage').classList.toggle('dock-closed',!visible);
    $('designDock').hidden=!visible;
    inspectLayer?.setAttribute('aria-expanded',String(visible));
    for(const button of dockTools){
      const selected=visible && button.dataset.dockSection===dockSection;
      button.setAttribute('aria-expanded',String(selected));
      $(button.dataset.dockSection).hidden=!selected;
    }
  }
  function closeDock() {
    setDockOpen(false);
    dockTrigger?.focus();
  }

  const activeSide = () => editSide;
  const activeList = () => state.layers[activeSide()];
  const findSelected = () => activeList().find(layer => layer.id === state.selectedId);
  const checkedLayers = new Set();
  const selectedLayers = () => {
    const item=findSelected();
    if(!item)return [];
    if(checkedLayers.has(item.id))return activeList().filter(layer=>checkedLayers.has(layer.id));
    if(item.groupId)return activeList().filter(layer=>layer.groupId===item.groupId);
    return [item];
  };
  window.JCNStudioDesign={
    side:activeSide,
    printing:()=>printing && {...printing},
    setPrintType(value){
      if(state.step!=='design'||!dtf)return;
      const candidate=dtf.selection({...printing,version:dtf.version,[editSide]:value});
      if(candidate[editSide]===printing[editSide] && candidate.version===printing.version)return;
      printing=candidate;
      emit3D('print-type',null);
      notifyDraft();
    },
    selected:()=>{const layer=findSelected();return layer ? {side:activeSide(),id:layer.id} : null;},
    selection:()=>selectedLayers().map(item=>({...item})),
    applyPrintTransforms(transforms){
      const items=selectedLayers();
      if(state.step!=='design' || activeTransform || items.some(item=>item.locked || item.hidden) ||
        items.length!==transforms.length || new Set(transforms.map(t=>t.id)).size!==items.length || transforms.some(t=>!items.some(i=>i.id===t.id) ||
          ![t.x,t.y,t.scale].every(Number.isFinite) || t.x<0 || t.x>100 || t.y<0 || t.y>100 || t.scale<20 || t.scale>300))return false;
      captureHistory();
      for(const t of transforms)Object.assign(items.find(item=>item.id===t.id),{x:t.x,y:t.y,scale:t.scale});
      renderLayers();
      return true;
    },
    selectSurfaceLayer, beginSurfaceTransform, clearSelection, nudgeSelection,
    update:editProperties, batch:editSelection, addTemplate, addVector:element=>{
      if(state.step==='design' && artwork.elementBounds({kind:'shape',element}))addLayer('shape',{name:element,element,color:shapePaletteColor});
    }
  };
  const currentProduct = () => products.find(product => product.id === state.product) || null;
  const showToast = message => {
    const toast = $('toast');toast.textContent = message;toast.classList.add('show');
    clearTimeout(toastTimer);toastTimer = setTimeout(() => toast.classList.remove('show'), 3400);
  };
  window.addEventListener('jcn:studio-notice', event => showToast(String(event.detail)));
  const showDialog = (title,message) => { $('dialogTitle').textContent=title;$('dialogText').textContent=message;$('demoDialog').showModal(); };
  function discardUnusedArtwork() {
    if(!artImages.size)return;
    const retained=new Set();
    const keep=layers=>[...layers.front,...layers.back].forEach(layer=>{if(layer.kind==='image')retained.add(layer.id);});
    keep(state.layers);
    [...undoStack,...redoStack].forEach(snapshot=>keep(JSON.parse(snapshot)));
    const removed=new Set();
    for(const [id,asset] of artImages){
      if(!retained.has(id)){removed.add(asset);artImages.delete(id);}
    }
    const retainedUrls=new Set(artImages.values());
    for(const asset of removed)if(!retainedUrls.has(asset))URL.revokeObjectURL(asset.url);
  }
  function clearArtworkUrls() {
    for(const asset of new Set(artImages.values()))URL.revokeObjectURL(asset.url);
    artImages.clear();
  }
  function captureHistory(snapshot=JSON.stringify(state.layers)) {
    const discarded=undoStack.length===35 || redoStack.length>0;
    undoStack.push(snapshot);
    if(undoStack.length>35)undoStack.shift();
    redoStack.length=0;
    if(discarded)discardUnusedArtwork();
  }
  function updateUndoButtons() {
    $('undoLayer').disabled = undoStack.length===0;
    $('redoLayer').disabled = redoStack.length===0;
  }
  function renderCategories() {
    const box=$('apparelCategoryFilter');box.replaceChildren();
    categories.forEach(category=>{
      const b=document.createElement('button');b.type='button';b.textContent=category;
      b.className='category-chip'+(category===state.category?' active':'');b.setAttribute('aria-pressed',String(category===state.category));
      b.onclick=()=>{state.category=category;renderCategories();renderCatalog();box.querySelector('[aria-pressed="true"]')?.focus();};box.append(b);
    });
  }
  function renderCatalog() {
    const match=String($('catalogSearch').value||'').trim().toLowerCase();
    const found=products.filter(p=>(state.category==='All'||p.category===state.category) && (p.name+' '+p.desc).toLowerCase().includes(match));
    $('categoryResultCount').textContent=catalogLoading ? 'Loading…' : found.length+' style'+(found.length!==1?'s':'');
    const empty=$('productEmptyState');
    empty.hidden=found.length>0;
    empty.textContent=catalogLoading ? 'Loading JCN apparel from the shop…' :
      catalogError ? 'Unable to load the real catalog: '+catalogError+' Start the backend or check your Vercel deployment.' :
      !products.length ? (catalogDiagnostics.received
        ? 'Apparel was returned, but no valid in-stock sizes, colors, or prices could be used.'
        : 'No blank apparel is enabled for customization yet. Ask the shop administrator to activate a product.') :
      'No matching customizable apparel. Try another category or search.';
    const holder=$('demoProductList');holder.replaceChildren();
    found.forEach(p=>{
      const button=document.createElement('button');button.type='button';button.className='demo-product'+(state.product===p.id?' selected':'');
      button.setAttribute('aria-pressed',String(state.product===p.id));
      if(p.image){
        const img=document.createElement('img');img.src=p.image;img.alt='';img.loading='lazy';
        img.onerror=()=>{img.hidden=true;};
        button.append(img);
      }
      const content=document.createElement('span');content.className='product-choice-copy';
      const title=document.createElement('strong');title.textContent=p.name;
      const desc=document.createElement('small');desc.textContent=p.category+(p.model?'':' · 3D unavailable');
      const price=document.createElement('em');price.textContent='Base price '+money(p.base)+' · '+p.sizes.length+' size'+(p.sizes.length>1?'s':'')+' in stock';
      content.append(title,desc,price);
      const tick=document.createElement('span');tick.className='select-tick';tick.textContent=state.product===p.id?'✓':'+';
      button.append(content,tick);button.onclick=()=>{
        if(!confirmProductSwitch(p))return;
        unavailableDraftProduct=null;
        selectProduct(p.id);
        notifyDraft();
        window.JCNStudioPhase1CloseCatalog?.();
      };holder.append(button);
    });
  }
  function confirmProductSwitch(next) {
    const previous=currentProduct();
    if(!previous || previous.id===next.id)return true;
    const hasVariants=window.JCNStudioPhase1State?.snapshot().variants.length;
    const hasDesign=state.layers.front.length || state.layers.back.length || undoStack.length || redoStack.length;
    const compatible=Boolean(previous.model && next.model &&
      garmentRegistry.canTransferArtwork(previous.model,next.model));
    const discardDesign=hasDesign && !compatible;
    const items=[];
    if(hasVariants)items.push('selected sizes and colors');
    if(discardDesign)items.push('artwork and history because the new print surface is unverified or different');
    const keepArtwork=hasDesign && compatible ? ' Your artwork and edit history will carry over.' : '';
    if(items.length && !window.confirm('Changing apparel clears '+items.join(' and ')+'.'+keepArtwork+' Change apparel?'))return false;
    if(discardDesign){
      state.layers={front:[],back:[]};
      state.selectedId=null;
      undoStack.length=0;redoStack.length=0;
      clearArtworkUrls();
      renderLayers();
    }
    return true;
  }
  function resetProductUI(){
    state.product=null;
    $('openBodyFit').disabled=true;
    $('selectedProductName').textContent='No apparel selected';
    $('summaryProduct').textContent='Select an apparel';
    $('summaryImage').hidden=true;
    $('summaryImage').removeAttribute('src');
    $('summarySize').textContent='—';$('summaryColor').textContent='—';
    $('shirtSize').replaceChildren();$('shirtColor').replaceChildren();
    $('shirtSize').disabled=true;$('shirtColor').disabled=true;
    $('basePrice').textContent='Not selected';$('itemPrice').textContent='—';
    $('totalPrice').textContent='Pending';
    emit3D('selection', null);
    $('orderQty').max=1;
    const stock=$('jcnStockHint');if(stock)stock.textContent='Choose an available apparel to view stock.';
  }
  function availableStock(p,size) {
    return p ? Math.max(0,Number(p.sizeStock[size] || 0)) : 0;
  }
  function syncStock(){
    const p=currentProduct();if(!p)return;
    const stock=availableStock(p,state.size);
    const max=Math.min(30,stock); // checkout custom order has a max of 30 units
    $('orderQty').max=String(max);
    const label=$('jcnStockHint');if(label)label.textContent=stock+' available in size '+state.size;
    if(state.qty>max)setQty(max || 1);
    $('increaseQty').disabled=state.qty>=max;
    $('decreaseQty').disabled=state.qty<=1;
  }
  function selectProduct(id) {
    const next=products.find(p=>p.id===id);if(!next)return;
    const firstSelection=!state.product;
    const changingProduct=state.product!==id;
    state.product=id;
    $('openBodyFit').disabled=false;
    renderFitSummary();
    if(!next.sizes.includes(state.size))state.size=next.sizes[0];
    const defaultBlack=next.colors.find(c=>c.toLowerCase()==='black');
    // A named catalog color takes precedence on product changes. Restored drafts keep their color.
    const title=' '+next.name.toLowerCase().replace(/[^a-z0-9]+/g,' ')+' ';
    const namedColor=next.colors.find(color=>title.includes(' '+color.toLowerCase()+' '));
    if(namedColor && changingProduct)state.color=namedColor;
    else if(firstSelection && defaultBlack)state.color=defaultBlack;
    else if(!next.colors.includes(state.color))state.color=next.colors[0];
    const size=$('shirtSize'), color=$('shirtColor');size.replaceChildren();color.replaceChildren();
    size.disabled=false;color.disabled=false;
    for(const v of next.sizes){const opt=new Option(v,v);size.add(opt);}
    for(const v of next.colors){const opt=new Option(v,v);color.add(opt);}
    size.value=state.size;color.value=state.color;
    $('selectedProductName').textContent=next.name;
    $('summaryProduct').textContent=next.name;
    const summaryImage=$('summaryImage');
    summaryImage.hidden=!next.image;
    if(next.image)summaryImage.src=next.image;
    else summaryImage.removeAttribute('src');
    $('summarySize').textContent=state.size;$('summaryColor').textContent=state.color;
    $('basePrice').textContent='Base price '+money(next.base);
    $('itemPrice').textContent=money(next.base);
    const hint=$('jcnGarmentPreviewNote');
    if(hint)hint.textContent=next.model?'Preview your selection in 3D.':'3D preview unavailable for this product.';
    updateOrder();syncStock();renderCatalog();
    emit3D('selection', window.JCNStudio3DBridge.selection());
  }
  function updateOrder() {
    const p=currentProduct();
    $('summarySize').textContent=p?state.size:'—';
    $('summaryColor').textContent=p?state.color:'—';
    $('qtySummary').textContent='×'+state.qty;
    $('orderQty').value=state.qty;
    $('garmentSubtotal').textContent=p ? money(p.base*state.qty) : '—';
    $('totalPrice').textContent='Pending';
  }
  function setQty(value) {
    const n=Number(value),p=currentProduct();
    const max=p ? Math.min(30,availableStock(p,state.size)) : 1;
    state.qty=Number.isFinite(n)?Math.max(1,Math.min(max||1,Math.floor(n))):1;
    updateOrder();
    $('decreaseQty').disabled=state.qty<=1;
    $('increaseQty').disabled=!p || state.qty>=max;
  }
  function requestDesignReview() {
    if (!window.JCNStudioPhase1State?.canContinue()) {
      showDialog(
        "Complete Garment Selection",
        "Select a size, color and quantity, then confirm your selection."
      );
      return;
    }

    const printedSides = ["front", "back"].filter(side =>
      state.layers[side].some(layer => !layer.hidden)
    );

    if (!printedSides.length) {
      selectStep("design");

      showDialog(
        "Complete Your Design",
        "Please add at least one text, image or design element before continuing."
      );

      return;
    }

    const missing = printedSides.filter(side => {
      const format = dtf?.find(printing?.[side]);

      return !format ||
        !dtf?.eligible(format, side) ||
        printing?.version !== dtf?.version;
    });

    if (missing.length) {
      selectStep("design");
      selectEditSide(missing[0]);

      const sides = missing.map(side =>
        side === "front" ? "Front" : "Back"
      ).join(" and ");

      showDialog(
        "DTF Print Type Required",
        "Please choose a valid DTF print type for your " +
        sides +
        " artwork before continuing to Review."
      );

      $("demoDialog").addEventListener("close", () => {
        const field = $("jcnDtfType");

        if (field) {
          field.scrollIntoView({
            behavior: "smooth",
            block: "center"
          });

          field.focus();
        }
      }, { once: true });

      return;
    }

    selectStep("review");
  }

  function selectStep(step) {
    if(!['shirt','design','review'].includes(step))return;
    if(step!=='shirt' && !window.JCNStudioPhase1State?.canContinue())return;
    const previous=state.step;
    if(step==='design' && previous!=='design'){
      const variants=window.JCNStudioPhase1State.snapshot().variants;
      if(!variants.some(item=>item.size===state.size && item.color===state.color)){
        const chosen=variants[0];
        state.size=chosen.size;
        state.color=chosen.color;
        $('shirtSize').value=state.size;
        $('shirtColor').value=state.color;
        emit3D('selection',window.JCNStudio3DBridge.selection());
      }
    }
    if(previous==='design' && step!=='design'){
      designRevision++;
      designView={
        angle:state.angle,
        mode:$('designStage').classList.contains('jcn-place-mode')?'placement':'3d',
        framing:window.JCNStudio3D?.framing() ?? designView.framing
      };
    }
    state.step=step;
    setDockOpen(dockOpen);
    document.body.classList.toggle('design-step-active',step==='design');
    document.body.classList.toggle('phase1-compact-selection',step==='shirt');
    // Each step opens at its beginning instead of retaining the previous scroll offset.
    const editorPanel=$('editorPanel');
    if (editorPanel) editorPanel.scrollTop=0;
    document.querySelectorAll('.step-card').forEach(button=>{
      const yes=button.dataset.step===step;
      button.classList.toggle('active',yes);
      if(yes)button.setAttribute('aria-current','step');
      else button.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-content]').forEach(content=>content.hidden=content.dataset.content!==step);
    if(previous!==step && (previous==='review' || step==='review'))emit3D('selection',window.JCNStudio3DBridge.selection());
    if(previous!==step && step==='design'){
      window.JCNStudio3D?.setMode(designView.mode,designView.framing);
      setView(designView.angle,false);
    } else if(previous!==step && step==='review'){
      window.JCNStudio3D?.setMode('3d','shirt');
      setView('front',false);
    }
    emit3D('step',{step});
    $('bottomGuidance').querySelector('span').textContent=step==='shirt'
      ? 'Confirm your selection to start customizing.'
      : step==='review' ? 'Review your garment selection and artwork. Printing is quoted separately.'
      : 'Edit front and back artwork and preview it on the supported garment.';
    if(previous!==step)notifyDraft();
  }
  function renderPlacement() {
    for(const button of document.querySelectorAll('[data-edit-side]')){
      const selected=button.dataset.editSide===editSide;
      button.classList.toggle('active',selected);
      button.setAttribute('aria-pressed',String(selected));
    }
    $('printSideName').textContent=editSide==='front'?'Front side':'Back side';
    renderLayers();
  }
  function selectEditSide(side) {
    if(!['front','back'].includes(side))return;
    if(editSide!==side){
      emit3D('edit-side',{side});
      checkedLayers.clear();
      editSide=side;
      state.placement=side;
      state.selectedId=null;
      renderPlacement();
    }
    setView(side,false);
  }
  function setView(view,notify=true) {
    const previous=state.angle;
    state.angle=view;
    document.querySelectorAll('[data-view]').forEach(button=>{
      const selected=button.dataset.view===view;
      button.classList.toggle('active',selected);
      button.setAttribute('aria-pressed',String(selected));
    });
    emit3D('view',{view});
    if(notify && !window.JCNStudio3DReady) showToast('3D viewer is loading; angle preview will activate when ready.');
    if(previous!==view)notifyDraft();
  }
  function selectLayer(id) {
    checkedLayers.clear();
    state.selectedId=id;
    setDockOpen(true);
    setInspectorExpanded(true);
    renderLayers();
  }
  function clearSelection() {
    if (state.selectedId === null) return;
    checkedLayers.clear();state.selectedId = null;
    renderLayers();
  }
  const placementContext=document.createElement('canvas').getContext?.('2d');
  function refreshSurface(items) {
    for(const item of items){
      const element=document.querySelector('.art-layer[data-layer-id="'+item.id+'"]');
      if(element)positionArtwork(element,item);
    }
    emit3D('layers',null);
  }
  function moveGroup(anchor,initial,dx,dy,snap=false) {
    const start=initial.get(anchor);
    let x=Math.max(0,Math.min(100,start.x+dx)), y=Math.max(0,Math.min(100,start.y+dy));
    if(snap && $('jcnSnapArtwork')?.checked && placementContext){
      const box=artwork.footprint(placementContext,{...anchor,...start},anchor.sourcePixels);
      if(box)({x,y}=artwork.snapPosition(box,x,y,1.4,window.JCNStudioDTFEditor?.guide(activeSide())));
    }
    const samples=[...initial.values()];
    const tx=Math.max(-Math.min(...samples.map(p=>p.x)),Math.min(100-Math.max(...samples.map(p=>p.x)),x-start.x));
    const ty=Math.max(-Math.min(...samples.map(p=>p.y)),Math.min(100-Math.max(...samples.map(p=>p.y)),y-start.y));
    let changed=false;
    for(const [item,pose] of initial){
      const nextX=pose.x+tx, nextY=pose.y+ty;
      if(item.x!==nextX || item.y!==nextY){item.x=nextX;item.y=nextY;changed=true;}
    }
    if(changed)refreshSurface(initial.keys());
    return changed;
  }

  function applyGroupPose(anchor,original,kind,next) {
    const center=original.get(anchor);
    if(kind==='scale'){
      const values=[...original.values()];
      next=Math.max(...values.map(p=>20*center.scale/p.scale),Math.min(...values.map(p=>300*center.scale/p.scale),next));
    }
    const ratio=kind==='scale'?next/center.scale:1;
    const angle=kind==='rotate'?(next-center.rotate)*Math.PI/180:0;
    const sin=Math.sin(angle),cos=Math.cos(angle);
    const candidates=[...original].map(([item,p])=>{
      const dx=(p.x-center.x)*ratio,dy=(p.y-center.y)*ratio;
      return [item,{x:center.x+dx*cos-dy*sin,y:center.y+dx*sin+dy*cos,
        scale:kind==='scale'?(item===anchor?next:p.scale*ratio):p.scale,
        rotate:kind==='rotate' && item===anchor?next:angle?((p.rotate+next-center.rotate+540)%360)-180:p.rotate}];
    });
    if(candidates.some(([,p])=>p.x<0 || p.x>100 || p.y<0 || p.y>100))return;
    for(const [item,pose] of candidates)Object.assign(item,pose);
    refreshSurface(original.keys());
  }

  function editProperties(patch) {
    const item=findSelected(),items=selectedLayers();
    if(state.step!=='design' || !item || items.some(layer=>layer.locked))return;
    const before=JSON.stringify(state.layers);
    const pose=()=>new Map(items.map(layer=>[layer,{x:layer.x,y:layer.y,scale:layer.scale,rotate:layer.rotate}]));
    if(Number.isFinite(patch.scale))applyGroupPose(item,pose(),'scale',Math.max(20,Math.min(300,patch.scale)));
    if(Number.isFinite(patch.rotate))applyGroupPose(item,pose(),'rotate',Math.max(-180,Math.min(180,patch.rotate)));
    if(Number.isFinite(patch.x) || Number.isFinite(patch.y))moveGroup(item,pose(),
      Number.isFinite(patch.x)?patch.x-item.x:0,Number.isFinite(patch.y)?patch.y-item.y:0);
    const candidate={...item,...patch};
    Object.assign(item,artwork.appearance(candidate));
    if(/^#[0-9a-f]{6}$/i.test(patch.color))item.color=patch.color;
    if(before!==JSON.stringify(state.layers)){captureHistory(before);renderLayers();}
  }

  function editSelection(command) {
    const items=selectedLayers();
    if(state.step!=='design' || !items.length || (command!=='duplicate' && items.some(item=>item.locked)))return;
    if(command==='group' && items.length<2 || command==='ungroup' && !items.some(item=>item.groupId))return;
    const before=JSON.stringify(state.layers);
    const target=activeSide()==='front'?'back':'front';
    switch(command){
      case 'group': {
        const id=window.JCNStudioDrafts.newId();
        for(const item of items)item.groupId=id;
        break;
      }
      case 'ungroup': for(const item of items)delete item.groupId; break;
      case 'duplicate': {
        const grouped=items.length>1?window.JCNStudioDrafts.newId():null;
        const dx=Math.min(5,100-Math.max(...items.map(item=>item.x)));
        const dy=Math.min(5,100-Math.max(...items.map(item=>item.y)));
        for(const item of items){
          const clone={...item,id:state.nextId++,locked:false,x:item.x+dx,y:item.y+dy,name:item.name+' copy'};
          if(grouped)clone.groupId=grouped;else delete clone.groupId;
          const asset=artImages.get(item.id);
          if(asset)artImages.set(clone.id,asset);
          activeList().push(clone);state.selectedId=clone.id;
        }
        break;
      }
      case 'delete':
        state.layers[activeSide()]=activeList().filter(item=>!items.includes(item));state.selectedId=null;break;
      case 'side':
        state.layers[activeSide()]=activeList().filter(item=>!items.includes(item));
        for(const item of items){item.side=target;state.layers[target].push(item);}
        selectEditSide(target);state.selectedId=items[0].id;break;
      default:return;
    }
    checkedLayers.clear();captureHistory(before);renderLayers();
  }

  function addTemplate(name) {
    if(state.step!=='design' || !['studio-mark','pattern-lockup'].includes(name))return;
    captureHistory();checkedLayers.clear();
    const groupId=window.JCNStudioDrafts.newId();
    const layers=name==='studio-mark' ? [
      {kind:'shape',element:'ring',name:'Frame',color:'#ad8240',y:44,scale:130},
      {kind:'text',text:'JCN',name:'Wordmark',font:'Georgia',color:'#20201d',y:44,scale:70},
      {kind:'text',text:'APPAREL STUDIO',name:'Caption',font:'Arial',color:'#20201d',y:64,scale:47}
    ] : [
      {kind:'shape',element:'stripes',name:'Stripe panel',color:'#8b6738',y:42,scale:85},
      {kind:'text',text:'JCN ATELIER',name:'Caption',font:'Georgia',color:'#20201d',y:58,scale:62}
    ];
    for(const entry of layers){
      const id=state.nextId++;
      activeList().push({x:50,y:50,scale:100,rotate:0,opacity:100,hidden:false,locked:false,
        ...entry,id,groupId,side:activeSide()});
      state.selectedId=id;
    }
    setInspectorExpanded(true);renderLayers();
  }
  function selectSurfaceLayer(side,id) {
    const layer=state.layers[side]?.find(item=>item.id===id && !item.hidden);
    if (state.step!=='design' || !layer) return null;
    const changed = editSide!==side || state.selectedId!==id;
    if(editSide!==side || !checkedLayers.has(id))checkedLayers.clear();
    state.placement=editSide=side;
    state.selectedId=id;
    if(changed){setInspectorExpanded(true);renderPlacement();}
    return layer;
  }
  function beginSurfaceTransform(side,id) {
    if(activeTransform)return null;
    const layer=selectSurfaceLayer(side,id);
    if(!layer)return null;
    const items=selectedLayers();
    const original=new Map(items.map(item=>[item,{x:item.x,y:item.y,scale:item.scale,rotate:item.rotate}]));
    const initial=original.get(layer);
    const snapshot=items.some(item=>item.locked) ? null : JSON.stringify(state.layers);
    const token={};
    activeTransform=token;
    return {
      movable:Boolean(snapshot), initial,
      move(dx,dy){
        if(activeTransform===token && snapshot && findSelected()===layer)moveGroup(layer,original,dx,dy,true);
      },
      set(kind,value){
        if(activeTransform!==token || !snapshot || findSelected()!==layer || !Number.isFinite(value))return;
        const input=$(kind==='scale'?'elementSize':'elementRotation');
        const next=Math.max(Number(input.min),Math.min(Number(input.max),Math.round(value)));
        applyGroupPose(layer,original,kind,next);
        input.value=layer[kind];$(input.id+'Label').textContent=layer[kind]+(kind==='scale'?'%':'°');
      },
      finish(commit){
        if(activeTransform!==token)return;
        activeTransform=null;
        if(!snapshot || !state.layers[side].includes(layer) || snapshot===JSON.stringify(state.layers))return;
        if(!commit){for(const [item,pose] of original)Object.assign(item,pose);renderLayers();return;}
        captureHistory(snapshot);
        updateUndoButtons();
        notifyDraft();
      }
    };
  }
  function nudgeSelection(dx,dy) {
    const layer=findSelected();
    const items=selectedLayers();
    if(state.step!=='design' || !layer || layer.hidden || items.some(item=>item.locked))return false;
    const snapshot=JSON.stringify(state.layers);
    if(moveGroup(layer,new Map(items.map(item=>[item,{x:item.x,y:item.y}])),dx,dy)){
      captureHistory(snapshot);
      updateUndoButtons();
      notifyDraft();
    }
    return true;
  }
  function addLayer(kind,data={},asset) {
    captureHistory();
    const layer={kind,x:50,y:50,scale:100,rotate:0,opacity:100,hidden:false,locked:false,...data,id:state.nextId++,side:activeSide()};
    if(asset)artImages.set(layer.id,asset);
    activeList().push(layer);
    checkedLayers.clear();state.selectedId=layer.id;
    setInspectorExpanded(true);
    renderLayers();
    return layer;
  }
  function aiArtworkContext() {
    const product=currentProduct();
    const permitted=window.JCNChatDesign?.canApply({
      step:state.step,
      productId:product?.id,
      model:product?.model,
      validated:window.JCNStudioPhase1State?.canContinue()===true
    });
    if(!permitted)return null;
    const color=state.color;
    const colorway=product.model.colorways?.[color.trim().toLowerCase()];
    return {
      productId:product.id, modelId:product.model.id, revision:designRevision,
      size:state.size, variants:window.JCNStudioPhase1State.snapshot().variants,
      category:product.category, color,
      colorHex:colorway?.body ?? window.JCNStudioPhase1State.swatch(color)
    };
  }
  function escapeStr(s) {return String(s||'').trim();}
  window.JCNStudioAIDesign = Object.freeze({
    artworkContext:aiArtworkContext,
    async applyArtwork({blob, placement, context, signal, isCurrent}) {
      if(!(blob instanceof Blob) || blob.type!=='image/png' || !['front','back'].includes(placement)){
        throw Error('Choose a valid generated design and print side.');
      }
      function checkPlacement() {
        signal?.throwIfAborted();
        const current=aiArtworkContext();
        if(!context || !current || JSON.stringify(current)!==JSON.stringify(context) || (isCurrent && !isCurrent())){
          throw Error('The garment selection changed. Check the garment and print side again.');
        }
        if(state.layers[placement].length>=50){
          throw Error('Remove an unused '+placement+' artwork layer before adding another.');
        }
        if(activeTransform || document.querySelector('dialog[open]')){
          throw Error('Finish the active edit or close the Studio dialog before applying artwork.');
        }
      }
      checkPlacement();
      if(!window.JCNStudioPro)throw Error('The artwork editor is still loading.');
      const asset=await prepareArtwork(blob);
      try {
        checkPlacement();
      } catch(error) {
        URL.revokeObjectURL(asset.url);
        throw error;
      }
      selectEditSide(placement);
      const layer=addArtwork(asset,'AI Design');
      return { layerId:layer.id, assetId:layer.assetId, side:layer.side };
    },

    apply(rawConcept){

      const helper=window.JCNChatDesign;

      if(!helper){
        throw Error('Design assistance is unavailable.');
      }

      const concept=helper.validate(rawConcept);
      const product=currentProduct();

      const permitted=helper.canApply({
        step:state.step,
        productId:product?.id,
        model:product?.model,
        validated:window.JCNStudioPhase1State
          ?.canContinue()===true
      });

      if(!permitted){
        throw Error(
          'Confirm your size and color, then open Customize.'
        );
      }

      if(state.layers.front.length>=50){
        throw Error(
          'Remove an unused front artwork layer before adding another.'
        );
      }

      if($('demoDialog')?.open || $('bodyfitPanel')?.open){
        throw Error('Close the active Studio dialog first.');
      }

      selectEditSide('front');

      const layer=addLayer('text',{
        ...window.JCNStudioPro?.newTextAppearance(),
        name:concept.text.slice(0,22),
        text:concept.text,
        color:helper.textColor(state.color),
        font:$('demoFont').value || 'Arial'
      });

      showToast(
        'Suggested text added to the front. Edit or undo it using the existing tools.'
      );

      return {
        success:true,
        layerId:layer.id,
        side:layer.side
      };
    }

  });

  function addText() {
    const val=escapeStr($('demoText').value);
    if(!val){showToast('Enter text to add a layer.');$('demoText').focus();return;}
    const layer=addLayer('text',{name:val.slice(0,22),text:val,color:$('demoTextColor').value,font:$('demoFont').value,
      ...window.JCNStudioPro?.newTextAppearance()});
    showToast('Text added to '+layer.side+' shirt preview. Drag to reposition.');
  }
  const shapeEntries=[{label:'Star',symbol:'★'},{label:'Heart',symbol:'♥'},{label:'Circle',symbol:'●'},{label:'Square',symbol:'■'},{label:'Arrow',symbol:'➜'},{label:'Spark',symbol:'✦'}];
  // JCN_EXPANDED_SHAPE_LIBRARY
  shapeEntries.push(... [
  {
    "label": "Triangle",
    "symbol": "▲"
  },
  {
    "label": "Inverted Triangle",
    "symbol": "▼"
  },
  {
    "label": "Diamond",
    "symbol": "◆"
  },
  {
    "label": "Pentagon",
    "symbol": "⬟"
  },
  {
    "label": "Hexagon",
    "symbol": "⬢"
  },
  {
    "label": "Moon",
    "symbol": "☾"
  },
  {
    "label": "Sun",
    "symbol": "☀︎"
  },
  {
    "label": "Cross",
    "symbol": "✚"
  },
  {
    "label": "Flower",
    "symbol": "✿"
  },
  {
    "label": "Music",
    "symbol": "♫"
  },
  {
    "label": "Lightning",
    "symbol": "⚡︎"
  },
  {
    "label": "Infinity",
    "symbol": "∞"
  },
  {
    "label": "X Mark",
    "symbol": "✖"
  },
  {
    "label": "Check",
    "symbol": "✓"
  }
]);

  // JCN COLLAPSIBLE SHAPE COLOR PALETTE

  const shapePaletteColors = [
    "#ffffff","#e5e7eb","#9ca3af","#6b7280","#374151","#000000",
    "#fecaca","#f87171","#ef4444","#dc2626","#991b1b","#7f1d1d",
    "#fed7aa","#fdba74","#fb923c","#f97316","#c2410c","#7c2d12",
    "#fef3c7","#fef08a","#fde047","#facc15","#eac35c","#a16207",
    "#dcfce7","#86efac","#4ade80","#22c55e","#15803d","#14532d",
    "#ccfbf1","#99f6e4","#5eead4","#14b8a6","#0f766e","#134e4a",
    "#e0f2fe","#7dd3fc","#38bdf8","#0ea5e9","#0369a1","#0c4a6e",
    "#dbeafe","#93c5fd","#60a5fa","#3b82f6","#1d4ed8","#172554",
    "#f3e8ff","#d8b4fe","#a855f7","#9333ea","#6b21a8","#3b0764",
    "#fce7f3","#f9a8d4","#f472b6","#ec4899","#be185d","#831843",
    "#f5e6d3","#d6b28b","#b08968","#8b5e3c","#795548","#422006"
  ];

  function syncShapePalette() {
    const panel = $("jcnShapePalettePanel");
    if (!panel) return;

    const selected = findSelected();

    if (selected?.kind === "shape" &&
        /^#[0-9a-f]{6}$/i.test(selected.color)) {
      shapePaletteColor = selected.color.toLowerCase();
    }

    const locked = selected?.kind === "shape" &&
      selectedLayers().some(layer => layer.locked);

    $("jcnPalettePreview").style.background = shapePaletteColor;

    $("jcnPaletteColorLabel").textContent =
      shapePaletteColor.toUpperCase();

    panel.querySelectorAll("[data-palette-color]").forEach(button => {
      const active =
        button.dataset.paletteColor === shapePaletteColor;

      button.disabled = Boolean(locked);
      button.setAttribute("aria-pressed", String(active));

      button.style.outline =
        active ? "2px solid #eac35c" : "none";

      button.textContent = active ? "\u2713" : "";
    });
  }

  function applyShapePaletteColor(color) {
    if (state.step !== "design") return;
    if (!shapePaletteColors.includes(color)) return;

    const selected = findSelected();

    if (selected?.kind === "shape" &&
        selectedLayers().some(layer => layer.locked)) {
      return;
    }

    shapePaletteColor = color;

    if (selected?.kind === "shape") {
      editProperties({color});
    }

    syncShapePalette();
  }

  function mountShapePalette(holder) {
    if ($("jcnShapePalettePanel")) return;

    const panel = document.createElement("div");
    panel.id = "jcnShapePalettePanel";

    const style = document.createElement("style");
    style.textContent = [
      "#jcnShapePalettePanel{margin:10px 0;min-width:0}",
      "#jcnShapePaletteDrawer[hidden]{display:none!important}",
      "#elementsAccordion .jcn-palette-open > :not(#jcnShapePalettePanel){display:none!important}",
      "#elementsGrid{max-height:240px;overflow-y:auto}",
      "#jcnPaletteSwatches{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;padding:4px;max-height:230px;overflow-y:auto}",
      "#jcnPaletteSwatches button{min-width:0;width:100%;aspect-ratio:1;border:1px solid #777;border-radius:5px;cursor:pointer;font-weight:bold;text-shadow:0 0 3px #000}",
      "#jcnPaletteSwatches button:disabled{cursor:not-allowed;opacity:.55}"
    ].join("\n");

    document.head.append(style);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "jcnShapePaletteDrawer");
    toggle.style.cssText =
      "width:100%;display:flex;align-items:center;gap:10px;" +
      "padding:10px;border:1px solid #96763a;" +
      "border-radius:9px;cursor:pointer;";

    const preview = document.createElement("span");
    preview.id = "jcnPalettePreview";
    preview.style.cssText =
      "width:25px;height:25px;border:1px solid #999;" +
      "border-radius:5px;flex-shrink:0;";

    const label = document.createElement("span");
    label.textContent = "Color Palette";
    label.style.flex = "1";

    const arrow = document.createElement("span");
    arrow.textContent = "\u2304";

    toggle.append(preview, label, arrow);

    const drawer = document.createElement("div");
    drawer.id = "jcnShapePaletteDrawer";
    drawer.hidden = true;
    drawer.style.cssText = "padding:10px 0;";

    const heading = document.createElement("strong");
    heading.textContent = "Choose Element Color";

    const colorLabel = document.createElement("p");
    colorLabel.id = "jcnPaletteColorLabel";
    colorLabel.style.cssText = "font-size:12px;margin:8px 0;";

    const palette = document.createElement("div");
    palette.id = "jcnPaletteSwatches";

    for (const color of shapePaletteColors) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.paletteColor = color;
      button.title = color;
      button.setAttribute("aria-label", "Choose color " + color);
      button.style.background = color;
      button.style.color = "#ffffff";

      button.onclick = () => applyShapePaletteColor(color);

      palette.append(button);
    }

    const done = document.createElement("button");
    done.type = "button";
    done.textContent = "Done - Back to Elements";
    done.style.cssText =
      "width:100%;padding:10px;margin-top:12px;" +
      "background:#eac35c;color:#111;border:0;" +
      "border-radius:8px;font-weight:bold;cursor:pointer;";

    function setDrawer(open) {
      drawer.hidden = !open;

      holder.parentElement.classList.toggle(
        "jcn-palette-open", open
      );

      toggle.setAttribute("aria-expanded", String(open));
      arrow.textContent = open ? "\u2303" : "\u2304";

      if (open) syncShapePalette();
    }

    toggle.onclick = () => setDrawer(drawer.hidden);

    done.onclick = () => {
      setDrawer(false);
      toggle.focus();
    };

    drawer.append(heading, colorLabel, palette, done);
    panel.append(toggle, drawer);
    holder.before(panel);

    syncShapePalette();
  }

  function renderShapes() {
    const holder=$('elementsGrid');holder.replaceChildren();
    mountShapePalette(holder);
    shapeEntries.forEach(shape=>{
      const button=document.createElement('button');button.type='button';button.title='Add '+shape.label;
      button.innerHTML='<span></span><small></small>';button.querySelector('span').textContent=shape.symbol;
      button.querySelector('small').textContent=shape.label;
      button.onclick=()=>{addLayer('shape',{name:shape.label,symbol:shape.symbol,color:shapePaletteColor});showToast(shape.label+' added on the shirt preview.');};
      holder.append(button);
    });
  }
  function updateDesignSummary() {
    const front=state.layers.front.filter(layer=>!layer.hidden).length;
    const back=state.layers.back.filter(layer=>!layer.hidden).length;
    const printSides=[front?'front':'',back?'back':''].filter(Boolean);
    $('designType').textContent=printSides.length?'Print sides: '+printSides.join(' & '):'No print sides with artwork';
    $('designText').textContent=front+back ? 'Front '+front+' layer'+(front!==1?'s':'')+' · Back '+back+' layer'+(back!==1?'s':'') : 'No visible artwork';
    $('layerCount').textContent=String(activeList().length);
    $('jcnReviewFrontCount').textContent=front ? front+(front===1?' layer':' layers') : 'No artwork';
    $('jcnReviewBackCount').textContent=back ? back+(back===1?' layer':' layers') : 'No artwork';
  }
  function positionArtwork(item, layer) {
    const {x,y,rotation,scale,opacity}=artwork.transform(layer);
    item.style.left=x+'%';
    item.style.top=y+'%';
    item.style.transform='translate(-50%, -50%) rotate('+rotation+'deg) scale('+scale+')';
    item.style.opacity=opacity;
  }
  function renderLayers() {
    const root=$('shirtPrintLayers'),list=$('layerList');root.replaceChildren();list.replaceChildren();
    const arr=activeList();
    const selectedIds=new Set(selectedLayers().map(layer=>layer.id));
    arr.forEach((layer,index)=>{
      if(!layer.hidden){
        const item=document.createElement('button');item.type='button';item.className='art-layer'+(selectedIds.has(layer.id)?' is-selected':'');
        positionArtwork(item,layer);
        item.dataset.layerId=String(layer.id);item.title='Drag '+layer.name+' to move it within the print area';
        if(layer.locked){item.classList.add('is-locked');item.title=layer.name+' is locked';}
        item.setAttribute('aria-label',item.title);
        if(layer.kind==='image'){
          const asset=artImages.get(layer.id);
          if(asset?.decoded){
            const sprite=document.createElement('canvas');
            item.style.width=artwork.paintImageSprite(sprite,layer,asset.decoded)+'%';
            sprite.setAttribute('aria-hidden','true');item.append(sprite);
          }else if(asset?.url){
            const img=document.createElement('img');
            img.src=asset.url;img.alt='';
            img.style.aspectRatio='1';
            img.style.objectFit='contain';
            item.style.width=artwork.imageWidth+'%';
            item.append(img);
          }
        } else {
          const sprite=document.createElement('canvas');
          const width=artwork.paintTextSprite(sprite,layer);
          if(width){
            item.style.width=width+'%';
            sprite.setAttribute('aria-hidden','true');
            item.append(sprite);
          }
        }
        root.append(item);
      }
      const wrap=document.createElement('div');wrap.className='layer-row-wrap'+(layer.hidden?' layer-hidden':'');
      const row=document.createElement('button');row.type='button';row.className='layer-row'+(layer.id===state.selectedId?' active':'');
      const kind=document.createElement('span');kind.className='layer-kind';kind.textContent=layer.kind==='text'?'T':layer.kind==='shape'?'✦':'▧';
      if(layer.kind==='image' && artImages.has(layer.id)){
        const thumbnail=document.createElement('img');
        thumbnail.src=artImages.get(layer.id).url;thumbnail.alt='';
        kind.replaceChildren(thumbnail);
      }
      const name=document.createElement('span');name.className='layer-name';name.textContent=layer.name;
      const pos=document.createElement('small');pos.textContent='#'+(index+1);
      row.append(kind,name,pos);
      row.onclick=()=>selectLayer(layer.id);
      const toggle=document.createElement('button');toggle.type='button';toggle.className='layer-toggle';toggle.textContent=layer.hidden?'◌':'◉';toggle.title=layer.hidden?'Show '+layer.name:'Hide '+layer.name;toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-pressed',String(!layer.hidden));
      toggle.onclick=()=>{captureHistory();layer.hidden=!layer.hidden;if(layer.hidden && layer.id===state.selectedId)state.selectedId=null;renderLayers();showToast(layer.hidden?'Layer hidden. Restore it from Layers.':'Layer visible again.');};
      const lock=document.createElement('button');
      lock.type='button';lock.className='layer-toggle layer-lock';
      lock.textContent=layer.locked?'Unlock':'Lock';
      lock.setAttribute('aria-label',(layer.locked?'Unlock ':'Lock ')+layer.name);
      lock.setAttribute('aria-pressed',String(Boolean(layer.locked)));
      lock.onclick=()=>{
        captureHistory();layer.locked=!layer.locked;renderLayers();
        list.children[index]?.querySelector('.layer-lock')?.focus();
      };
      const check=document.createElement('input');check.type='checkbox';check.className='jcn-layer-check';
      check.setAttribute('aria-label','Include '+layer.name+' in layer selection');check.checked=checkedLayers.has(layer.id);
      check.onchange=()=>{
        if(check.checked){checkedLayers.add(layer.id);state.selectedId=layer.id;}
        else {
          checkedLayers.delete(layer.id);
          if(state.selectedId===layer.id)state.selectedId=[...checkedLayers].at(-1)??null;
        }
        renderLayers();list.children[index]?.querySelector('.jcn-layer-check')?.focus();
      };
      wrap.append(check,row,toggle,lock);list.append(wrap);
    });
    if(!arr.length){const p=document.createElement('p');p.className='empty-layers';p.textContent='No '+activeSide()+' elements yet. Add Text or an Element.';list.append(p);}
    const selected=findSelected();
    const selectionStatus=$('jcnArtworkSelection');
    if(selectionStatus){
      selectionStatus.hidden=!selected;
      const text=selected ? `${selected.name}${selected.locked ? ' · locked' : ''}` : '';
      const name=$('jcnArtworkSelectionName');
      if(name.textContent!==text)name.textContent=text;
    }
    $('designInspector').hidden=!selected;
    $('elementProperties').hidden=!selected;
    if(!selected)setInspectorExpanded(false);
    const locked=selectedLayers().some(layer=>layer.locked);
    for(const id of ['elementSize','elementRotation','elementOpacity','deleteSelectedNow','deleteLayer','raiseLayer','lowerLayer'])$(id).disabled=locked || !selected;
    for(const id of ['demoText','demoFont'])$(id).disabled=locked && selected.kind==='text';
    $('demoTextColor').disabled=locked;
    $('duplicateLayer').disabled=!selected;
    syncShapePalette();
    if(selected){
      $('selectedLayerName').textContent=selected.name+(locked?' · locked':'');
      for(const [id,value,label] of [['elementSize',selected.scale,selected.scale+'%'],['elementRotation',selected.rotate,selected.rotate+'°'],['elementOpacity',selected.opacity,selected.opacity+'%']]){
        $(id).value=value;$(id+'Label').textContent=label;
      }
      if(selected.kind==='text'){$('demoText').value=selected.text;$('demoFont').value=selected.font;$('demoTextColor').value=selected.color;}
    }
    updateDesignSummary();updateUndoButtons();
    emit3D('layers',null);
    notifyDraft();
  }
  function changeProperty(prop,value) {
    const selected=findSelected();if(!selected || selected.locked)return;
    const items=selectedLayers();
    if(items.some(item=>item.locked))return;
    if(prop==='scale' || prop==='rotate')applyGroupPose(selected,new Map(items.map(layer=>[layer,
      {x:layer.x,y:layer.y,scale:layer.scale,rotate:layer.rotate}])),prop,value);
    else selected[prop]=value;
    refreshSurface(items);
    $('elementSizeLabel').textContent=selected.scale+'%';
    $('elementRotationLabel').textContent=selected.rotate+'°';
    $('elementOpacityLabel').textContent=selected.opacity+'%';
  }
  function reorder(direction) {
    const arr=activeList(),i=arr.findIndex(l=>l.id===state.selectedId);if(i<0 || arr[i].locked)return;
    const target=i+direction;if(target<0||target>=arr.length)return;
    captureHistory();[arr[i],arr[target]]=[arr[target],arr[i]];renderLayers();
  }
  function undo() {
    if(!undoStack.length)return;
    adjustment=null;
    redoStack.push(JSON.stringify(state.layers));state.layers=JSON.parse(undoStack.pop());checkedLayers.clear();state.selectedId=null;renderLayers();
  }
  function redo() {
    if(!redoStack.length)return;
    adjustment=null;
    undoStack.push(JSON.stringify(state.layers));state.layers=JSON.parse(redoStack.pop());checkedLayers.clear();state.selectedId=null;renderLayers();
  }
  const measurementFields=[['shirtWidth','fitShirtWidth'],['garmentLength','fitGarmentLength'],['height','fitHeight'],['chest','fitChest'],
    ['waist','fitWaist'],['hip','fitHip'],['shoulder','fitShoulder']];
  let pendingFit=null, fitValidation=null, scanContext=null;
  const recommendationHome=$('bodyFitRecommendation').parentElement;
  function clearScan() {
    scanContext=null;
    if(pendingFit?.basis==='scan')showFitResult('');
    if(state.fitResult?.basis==='scan' && !state.fitResult.applied)state.fitResult=null;
  }
  window.JCNStudioBodyFit={clearScan, reviewScan({front,side,comparison,evidence=null,scanId=null,measuredChest=null,preference=null}) {
    if(!front?.ok || !side?.ok || !comparison?.agrees){
      clearScan();
      $('bodyFitResults').append($('bodyFitRecommendation'));
      showFitResult('Size recommendation unavailable. Retake matching front and side views.');
      return {reason:'scan-quality'};
    }
    if(["Slim","Regular","Relaxed"].includes(preference)){
      state.fitPreference=preference;
      $('fitPreference').value=preference;
    }

    scanContext={
      evidence,
      scanId,
      measuredChest,
      pairValid:true,
      productId:state.product
    };
    $('bodyFitResults').append($('bodyFitRecommendation'));
    const product=currentProduct();
    const result=product ? estimateConfirmedFit() : {reason:'chart'};
    if(result.size){
      state.fitResult={...result,productId:state.product,basis:'scan',applied:false};
      showFitResult('Selected garment: '+product.name+'. Fit preference: '+state.fitPreference+
        '. Measurement basis: '+(scanContext.measuredChest!=null ? 'customer-confirmed chest circumference after camera scan. ' : 'validated calibrated circumference. ')+(result.available?'In stock; checked again when applied.':'Currently out of stock.'),state.fitResult);
    }else{
      if(state.fitResult?.basis==='scan' && !state.fitResult.applied)state.fitResult=null;
      const reason={calibration:'This camera provides 2D pose proportions, without physical scale or measured chest circumference. Height calibration only estimates projected lengths; it cannot measure chest depth.',
        stale:'The calibrated measurement expired or belongs to another scan or garment.',
        'measurement-evidence':'A verified physical calibration and measured chest circumference are required.',
        chart:'The selected garment has no configured physical size-chart widths.',
        range:'The measured chest and fit allowance exceed the available garment widths.'}[result.reason] || 'Verified garment dimensions are unavailable.';
      showFitResult(
        result.reason==='calibration' ||
        result.reason==='measurement'
        ? 'Automatic size recommendation unavailable without a verified physical scale or confirmed chest measurement. Scan complete. Enter your measured chest circumference and fit preference, then check your recommended size.'
        : 'Size recommendation unavailable. '+reason
    );
    }
    return result;
  }};
  function cancelFitValidation() {
    if(!fitValidation)return;
    fitValidation.abort();
    fitValidation=null;
    $('applyBodyFit').disabled=false;
    if($('bodyFitStockStatus'))$('bodyFitStockStatus').textContent='';
  }
  function showFitResult(message, result=null) {
    cancelFitValidation();
    pendingFit=result ? {...result,chartKey:JSON.stringify(window.JCNStudioPhase1State.sizeChart())} : null;
    $('manualStatus').textContent=message;
    const recommendation=$('bodyFitRecommendation'), sizeHeading=$('bodyFitRecommendedSize');
    if(recommendation){
      recommendation.hidden=!message;
      sizeHeading.hidden=!message;
      sizeHeading.textContent=result ? 'Estimated recommended size: '+result.size :
        (scanContext?.pairValid && scanContext.measuredChest==null ? 'Confirm your chest measurement' : 'Size recommendation unavailable');
      $('bodyFitStockStatus').textContent='';
    }
    const confidence=$('manualFitConfidence');
    if(confidence){
      confidence.hidden=!result;
      confidence.textContent=!result ? '' : result.basis==='scan' ? 'Camera-assisted chart recommendation. Confirmed measurements, garment cut and fabric affect fit.' : result.method==='flat width'
        ? 'Direct chart comparison using your garment measurements. Fabric and cut can affect fit.'
        : 'Approximate fit using your chest circumference and selected fit allowance. A similar garment gives a more direct comparison.';
    }
    $('applyBodyFit').hidden=!message;
    $('applyBodyFit').disabled=!result?.available;
    $('applyBodyFit').dataset.disabledReason=result && !result.available ? 'The recommended size is out of stock.' : 'Complete BodyFit measurement verification first.';
    $('bodyFitApplyHint').hidden=!result?.available;
    $('applyBodyFit').textContent=result?.available ? 'Use recommended size '+result.size : 'Use Recommended Size';
  }
  function estimateConfirmedFit() {
    const chart=window.JCNStudioPhase1State?.sizeChart() ?? [];
    if(state.fitMethod==='auto' &&
        scanContext?.measuredChest!=null &&
        scanContext.productId===state.product){

      return window.JCNStudioSizing.estimateAssisted(
        chart,
        {
          pairValid:scanContext.pairValid,
          measuredChest:scanContext.measuredChest,
          preference:state.fitPreference
        }
      );
    }

    if(state.fitMethod==='auto')return window.JCNStudioSizing.estimateScan(chart,scanContext?.evidence,
      {productId:state.product,scanId:scanContext?.scanId,preference:state.fitPreference});
    return window.JCNStudioSizing.estimate(chart,state.manual,state.fitPreference);
  }
  function renderFitMethod() {
    if(state.fitMethod==='manual')recommendationHome.append($('bodyFitRecommendation'));
    document.querySelectorAll('[data-fit-method]').forEach(b=>{const active=b.dataset.fitMethod===state.fitMethod;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
    $('autoFitSettings').hidden=state.fitMethod!=='auto';$('manualFitSettings').hidden=state.fitMethod!=='manual';
    $('cameraStage').hidden=state.fitMethod!=='auto';
  }
  function saveManual(event) {
    event.preventDefault();
    const measure={};
    for(const [name,id] of measurementFields){
      const element=$(id);
      if(!element)continue;
      if(element.value && !element.checkValidity()){element.reportValidity();return;}
      measure[name]=element.value ? Number(element.value) : null;
    }
    state.manual=measure;state.fitPreference=$('fitPreference').value;
    const result=estimateConfirmedFit();
    state.fitResult=result.size ? {...result,productId:state.product,applied:false} : null;
    if(result.size){
      const length=result.lengthCm ? ' and '+result.lengthCm.toFixed(1)+' cm in length' : '';
      const prefix=$('bodyFitRecommendedSize') ? 'Chart measurements · ' : 'Estimated size '+result.size+' · ';
      const message=prefix+result.widthCm.toFixed(1)+' cm flat garment width'+length+'.'
        +(result.available?'':' This size is currently out of stock.');
      showFitResult(message,state.fitResult);
    } else {
      showFitResult({
        measurement:'Enter a chest circumference or flat garment width to estimate a size.',
        chart:'This product has no configured flat widths. Choose a size in Shirt & Size.',
        range:'The required width is larger than the sizes measured in this chart.',
        'length-chart':'The width-matching sizes have no measured lengths. Clear the length field for a width-only estimate.',
        'length-range':'The measured lengths in this chart are shorter than your reference for the matching widths.'
      }[result.reason]);
    }
    renderFitSummary();
    notifyDraft();
  }
  function renderFitSummary() {
    const fit=$('jcnReviewFit');
    if(!fit)return;
    const result=state.fitResult?.productId===state.product ? state.fitResult : null;
    const text=result ? (result.basis==='scan'?'Camera-assisted estimate: ':'Manual estimate: ')+result.size+' ('+result.method+'). '
      +(result.applied?'Applied to the size picker.':'The size picker was left as selected.')
      : Object.values(state.manual||{}).some(value=>value!=null) ? 'Manual measurements recorded.' : '';
    fit.textContent=text;
    fit.closest('.jcn-review-fit').hidden=!text;
  }
  function captureDraft() {
    const product = currentProduct();
    const core = window.JCNStudioDrafts;
    const design = core.designSnapshot({ ...state, format: core.format,
      productId: product?.id ?? unavailableDraftProduct?.productId ?? '',
      modelId: product?.model?.id ?? unavailableDraftProduct?.modelId ?? '',
      garmentName: product?.name ?? unavailableDraftProduct?.garmentName ?? '',
      variants: unavailableDraftProduct?.variants ?? window.JCNStudioPhase1State.snapshot().variants,
      presentation: draftPresentation, printing,
      history: { undo: undoStack.map(frame=>JSON.parse(frame)), redo: redoStack.map(frame=>JSON.parse(frame)) }
    });
    return { design, assets: new Map([...artImages.values()].map(asset => [asset.id, asset.blob])) };
  }

  async function restoreDraft(saved, assets, canApply) {
    const urls = new Map();
    try {
      await Promise.all([...assets].map(async ([id, blob]) => {
        const url = URL.createObjectURL(blob);
        const image = new Image();
        urls.set(id, { id, blob, url, decoded:image });
        image.src = url;
        await image.decode();
      }));
      await loadCatalog(false);
      if (!canApply()) throw Error('The customer session changed.');
    } catch (cause) {
      for (const asset of urls.values()) URL.revokeObjectURL(asset.url);
      throw cause;
    }

    ++uploadRevision;
    selectStep('shirt');
    clearArtworkUrls();
    undoStack.splice(0, undoStack.length, ...saved.history.undo.map(frame=>JSON.stringify(frame)));
    redoStack.splice(0, redoStack.length, ...saved.history.redo.map(frame=>JSON.stringify(frame)));
    const all = [saved.layers, ...saved.history.undo, ...saved.history.redo].flatMap(frame=>[...frame.front,...frame.back]);
    for (const layer of all) if (layer.assetId) artImages.set(layer.id, urls.get(layer.assetId));
    const warnings = [];
    checkedLayers.clear();state.layers = saved.layers;
    state.nextId = all.reduce((next, layer)=>Math.max(next, layer.id+1), 1);
    state.selectedId = null;
    state.manual = {};
    dragging = adjustment = null;
    for (const field of ['fitResult','fitGuidance','fitPreference','fitMethod','placement','size','color']) state[field] = saved[field];
    editSide = saved.placement;
    draftPresentation = saved.presentation;
    printing = dtf?.selection(saved.printing,{historical:true});
    designView = { angle: saved.angle, mode: '3d', framing: saved.presentation==='avatar' ? 'full' : 'shirt' };
    const product = products.find(item=>item.id===saved.productId);
    unavailableDraftProduct = product ? null : saved;
    const selection = window.JCNStudioPhase1State;
    if (product) {
      state.product = product.id;
      selectProduct(product.id);
      if (saved.size && state.size!==saved.size) warnings.push(`Saved size ${saved.size} is unavailable.`);
      if (saved.color && state.color!==saved.color) warnings.push(`Saved color ${saved.color} is unavailable.`);
      if (saved.modelId && product.model?.id!==saved.modelId) warnings.push('The garment model changed. Recheck artwork placement.');
    } else {
      resetProductUI();
      warnings.push(catalogError ? 'The catalog is unavailable. Try recovering again after reconnecting.' :
        'The saved garment is unavailable. Choose a replacement and check the artwork placement.');
    }
    await selection.refreshCatalog();
    renderPlacement();
    setView(saved.angle,false);
    for (const [,id] of measurementFields) $(id).value='';
    $('fitPreference').value=state.fitPreference;
    renderFitMethod();renderFitSummary();showFitResult('');
    window.dispatchEvent(new CustomEvent('jcn:studio-draft-presentation',{detail:saved.presentation}));
    if (product) {
      selection.restoreVariants({product_id:product.id, variants:saved.variants});
      const unavailable = saved.variants.filter(variant=>!product.sizes.includes(variant.size) || !product.colors.includes(variant.color));
      if (unavailable.length) warnings.push('Unavailable sizes and colors: '+unavailable.map(variant=>variant.size+' / '+variant.color).join(', ')+'.');
      if (saved.variants.length && await selection.validateSelection()) {
        if (canApply()) { selectStep(saved.step); setView(saved.angle,false); }
      } else if (saved.variants.length) warnings.push('Stock and price could not be confirmed. Check the saved variants before continuing.');
    }
    return warnings;
  }
  window.JCNStudioDraftBridge = { capture: captureDraft, restore: restoreDraft, catalog: () => catalogRequest };
  // -- Bind UI interactions --
  document.querySelectorAll('.step-card').forEach(b=>{
    b.onclick=()=>{
      if(b.dataset.step==='review')requestDesignReview();
      else selectStep(b.dataset.step);
    };
  });
  document.querySelectorAll('[data-view]').forEach(button=>button.onclick=()=>{
    const view=button.dataset.view;
    if(state.step==='design' && ['front','back'].includes(view))selectEditSide(view);
    else setView(view);
  });
  document.querySelectorAll('[data-edit-side]').forEach(b=>b.onclick=()=>selectEditSide(b.dataset.editSide));
  document.querySelectorAll('[data-fit-method]').forEach(b=>b.onclick=()=>{
    cancelFitValidation();
    showFitResult('');
    state.fitMethod=b.dataset.fitMethod;
    renderFitMethod();
    notifyDraft();
  });
  $('fitPreference').addEventListener('change',()=>{state.fitPreference=$('fitPreference').value;showFitResult('');notifyDraft();});
  $('openBodyFit').onclick=()=>{
    const product=currentProduct();
    if(state.step!=='shirt' || !product)return;
    const guide=$('bodyFitGarment');
    if(guide)guide.textContent=product.name+' size guide';
    showFitResult('');
    renderFitMethod();
    $('bodyfitPanel').showModal();
  };
  $('manualFitForm').addEventListener('input',()=>showFitResult(''));
  $('bodyfitPanel').addEventListener('close',cancelFitValidation);
  $('bodyFitChooseSize')?.addEventListener('click',()=>{
    $('bodyfitPanel').close();
    (document.querySelector('#jcnV2SizeChoices button[aria-pressed="true"]') ?? $('shirtSize')).focus();
  });
  $('applyBodyFit').onclick=async()=>{
    const dialog=$('bodyfitPanel'), apply=$('applyBodyFit');
    const productId=state.product, color=state.color, recommendation=pendingFit;
    const size=recommendation?.size;
    if(!dialog.open || fitValidation || !recommendation?.available || recommendation.productId!==productId ||
      !currentProduct()?.sizes.includes(size))return;
    const current=estimateConfirmedFit();
    if(current.size!==size || !current.available || recommendation.chartKey!==JSON.stringify(window.JCNStudioPhase1State.sizeChart())){
      showFitResult('The size chart or availability changed. Estimate again to check the current chart.');
      return;
    }
    const status=$('bodyFitStockStatus') ?? $('manualStatus');
    const request=new AbortController();
    fitValidation=request;
    apply.disabled=true;
    status.textContent='Checking live garment availability…';
    try {
      await loadCatalog(false);
      await window.JCNStudioPhase1State.refreshCatalog();
      if(request.signal.aborted || pendingFit!==recommendation || state.product!==productId || state.color!==color)return;
      if(!currentProduct()?.sizes.includes(size) || recommendation.chartKey!==JSON.stringify(window.JCNStudioPhase1State.sizeChart())){
        throw Error('The garment size chart or stock changed. Estimate again before applying a size.');
      }
      await window.JCNStudioPhase1State.validateFitSize({productId,size,color},request.signal);
    }catch(error){
      if(fitValidation===request && dialog.open)status.textContent=error.message || 'Garment availability could not be verified.';
      return;
    }finally {
      if(fitValidation===request){fitValidation=null;apply.disabled=false;}
    }
    if(request.signal.aborted || !dialog.open || pendingFit!==recommendation || state.step!=='shirt' ||
      state.product!==productId || state.color!==color)return;
    const latest=estimateConfirmedFit();
    if(latest.size!==size || !latest.available){
      showFitResult('The size chart or availability changed. Estimate again to check the current chart.');
      return;
    }
    const picker=$('shirtSize');
    picker.value=size;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    state.fitResult={...pendingFit,applied:true};
    renderFitSummary();
    notifyDraft();
    dialog.close();
    showToast('Size '+size+' selected in the garment picker.');
  };
  $('catalogSearch').addEventListener('input',renderCatalog);
  $('shirtSize').onchange=e=>{state.size=e.target.value;setQty(state.qty);syncStock();emit3D('selection',window.JCNStudio3DBridge.selection());notifyDraft();};
  $('shirtColor').onchange=e=>{state.color=e.target.value;updateOrder();emit3D('selection',window.JCNStudio3DBridge.selection());notifyDraft();};
  $('increaseQty').onclick=()=>setQty(state.qty+1);
  $('decreaseQty').onclick=()=>setQty(state.qty-1);
  $('orderQty').onchange=e=>setQty(e.target.value);
  $('insertText').onclick=addText;
  let textEditing=false;
  $('demoText').addEventListener('blur',()=>{textEditing=false;});
  $('demoText').addEventListener('input',e=>{
    const layer=findSelected();if(layer?.kind==='text' && !layer.locked){if(!textEditing)captureHistory();textEditing=true;layer.text=e.target.value;layer.name=e.target.value.slice(0,22)||'Text';renderLayers();}
  });
  $('demoFont').onchange=e=>{const layer=findSelected();if(layer?.kind==='text' && !layer.locked){captureHistory();layer.font=e.target.value;renderLayers();}};
  $('demoTextColor').onchange=e=>{const layer=findSelected();if(layer && !layer.locked){captureHistory();layer.color=e.target.value;renderLayers();}};
  async function prepareArtwork(file) {
    const blob=window.JCNStudioPro ? await window.JCNStudioPro.prepareImage(file) : file;
    if(!/^image\/(png|jpeg|webp)$/.test(blob.type) || !blob.size || blob.size>3_000_000){
      throw Error('Choose a PNG, JPG or WebP file up to 3 MB.');
    }
    const url=URL.createObjectURL(blob);
    const decoded=new Image();
    try {
      decoded.src=url;
      await decoded.decode();
      if(!decoded.naturalWidth || !decoded.naturalHeight || decoded.naturalWidth*decoded.naturalHeight>16_000_000){
        throw Error('Artwork dimensions are too large.');
      }
      return {blob,url,decoded};
    } catch {
      URL.revokeObjectURL(url);
      throw Error('Choose a valid image up to 16 megapixels.');
    }
  }
  function addArtwork(asset,name) {
    const assetId=window.JCNStudioDrafts.newId();
    return addLayer('image',{
      name:name.slice(0,24),assetId,
      sourcePixels:{width:asset.decoded.naturalWidth,height:asset.decoded.naturalHeight}
    },{...asset,id:assetId});
  }

  let uploadRevision=0;
  $('demoArtwork').onchange=async event=>{
    const file=event.target.files?.[0];
    if(!file)return;
    event.target.value='';
    const revision=++uploadRevision;
    const side=activeSide(),productId=state.product;
    let asset;
    try {
      asset=await prepareArtwork(file);
    } catch(error) {
      if(revision===uploadRevision)showDialog('Artwork could not be added',error.message);
      return;
    }
    if(revision!==uploadRevision || state.step!=='design' || activeSide()!==side || state.product!==productId){
      URL.revokeObjectURL(asset.url);
      if(revision===uploadRevision)showToast('The print side changed. Choose the image again when ready.');
      return;
    }
    addArtwork(asset,file.name);
    showToast('Image added to the '+side+' print area.');
  };
  for(const [id,prop] of [['elementSize','scale'],['elementRotation','rotate'],['elementOpacity','opacity']]){
    $(id).addEventListener('input',e=>{
      const layer=findSelected(),value=Number(e.target.value);
      if(!layer || layer.locked || layer[prop]===value)return;
      if(adjustment?.id!==layer.id || adjustment?.prop!==prop){
        captureHistory();
        adjustment={id:layer.id,prop};
      }
      changeProperty(prop,value);
    });
    const end=()=>{if(adjustment){adjustment=null;notifyDraft();}};
    $(id).addEventListener('change',end);
    $(id).addEventListener('blur',end);
  }
  $('raiseLayer').onclick=()=>reorder(1);$('lowerLayer').onclick=()=>reorder(-1);
  $('duplicateLayer').onclick=()=>editSelection('duplicate');

  $('undoLayer').onclick=undo;$('redoLayer').onclick=redo;
  $('manualFitForm').onsubmit=saveManual;
  // On desktop the compact navigation expands on mouse hover OR keyboard focus.
  // Unlike the old overlay, the workspace moves to accommodate it, so the shirt
  // and design controls aren't hidden behind the navigation.
  const navigation = $('appNav');
  const navPinKey = 'jcnExactStudioPhase13RefinedNavPinned';
  let navPinned = localStorage.getItem(navPinKey) === '1';
  const canHoverNav = () => matchMedia('(min-width:721px) and (hover:hover)').matches;
  function syncNavigation() {
    document.body.classList.toggle('nav-collapsed',!navPinned);
    document.body.classList.toggle('nav-pinned',navPinned);
    if(navPinned)document.body.classList.remove('nav-hover-expanded');
    $('navToggle').textContent = navPinned ? '«' : '»';
    $('navToggle').setAttribute('aria-label',navPinned?'Collapse sidebar':'Pin sidebar open');
    $('navToggle').setAttribute('aria-pressed',String(navPinned));
    $('navToggle').title = navPinned?'Collapse main menu':'Pin main menu open';
  }
  navigation.addEventListener('pointerenter',event=>{
    if(event.pointerType==='mouse' && !navPinned && canHoverNav())
      document.body.classList.add('nav-hover-expanded');
  });
  navigation.addEventListener('pointerleave',event=>{
    if(event.pointerType==='mouse' && !navPinned && !navigation.contains(document.activeElement))
      document.body.classList.remove('nav-hover-expanded');
  });
  navigation.addEventListener('focusin',()=>{
    if(!navPinned && matchMedia('(min-width:721px)').matches)
      document.body.classList.add('nav-hover-expanded');
  });
  navigation.addEventListener('focusout',event=>{
    if(!navPinned && !navigation.contains(event.relatedTarget) && !navigation.matches(':hover'))
      document.body.classList.remove('nav-hover-expanded');
  });
  navigation.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !navPinned) {
      document.body.classList.remove('nav-hover-expanded');
      document.activeElement?.blur?.();
    }
  });
  $('navToggle').onclick=()=>{
    navPinned=!navPinned;
    localStorage.setItem(navPinKey,navPinned?'1':'0');
    syncNavigation();
  };
  syncNavigation();
  // Shortcuts use the already working Phase 1.1 editing functions.
  $('nextToDesign').onclick=()=>selectStep('design');
  $('reviewBackToShirt').onclick=()=>selectStep('shirt');
  $('nextToReview').onclick=()=>requestDesignReview();
  $('reviewBackToDesign').onclick=()=>selectStep('design');
  $('closeDesignDock').onclick=closeDock;
  inspectLayer?.addEventListener('click',()=>{
    if (!findSelected()) return;
    dockTrigger=inspectLayer;
    setDockOpen(true);
    setInspectorExpanded(true);
    $('toggleAdjustments').focus();
  });
  $('hideSelectedLayer').onclick=()=>{
    const layer=findSelected();if(!layer)return;
    captureHistory();layer.hidden=true;state.selectedId=null;renderLayers();
    showToast('Selected element hidden. Restore it in Layers → eye icon.');
  };
  $('deselectLayer').onclick=clearSelection;
  $('showAllLayers').onclick=()=>{if(!activeList().some(l=>l.hidden))return;captureHistory();activeList().forEach(l=>l.hidden=false);renderLayers();showToast('All hidden elements restored on this side.');};
  // Hiding the adjustments is separate from hiding or deleting artwork.
  function setInspectorExpanded(open) {
    inspectorExpanded=Boolean(open);
    $('inspectorBody').hidden=!inspectorExpanded;
    const toggle=$('toggleAdjustments');
    toggle.setAttribute('aria-expanded',String(inspectorExpanded));
    toggle.innerHTML=inspectorExpanded?'Hide adjustments <span aria-hidden="true">⌃</span>':'Show adjustments <span aria-hidden="true">⌄</span>';
  }
  $('toggleAdjustments').addEventListener('click',()=>setInspectorExpanded(!inspectorExpanded));
  setInspectorExpanded(false);
  const deleteSelected=()=>{
    const current=findSelected();
    if(!current){showToast('Select an element to delete first.');return;}
    if(selectedLayers().some(layer=>layer.locked)){showToast('Unlock the selected layers before deleting them.');return;}
    editSelection('delete');
    showToast('Element deleted. Use Undo to restore it.');
  };
  $('deleteSelectedNow').onclick=deleteSelected;
  document.addEventListener('keydown',event=>{
    if(state.step!=='design' || $('demoDialog').open || event.target.closest('input,textarea,select,[contenteditable="true"]'))return;
    const key=event.key.toLowerCase();
    if((event.ctrlKey || event.metaKey) && !event.altKey && ['z','y'].includes(key)){
      event.preventDefault();
      if(key==='y' || event.shiftKey)redo();
      else undo();
    } else if(['delete','backspace'].includes(key) && findSelected()){
      event.preventDefault();deleteSelected();
    }
  });
  $('deleteLayer').onclick=deleteSelected;

  for(const tool of dockTools){
    tool.addEventListener('click',()=>{
      if(dockOpen && dockSection===tool.dataset.dockSection){closeDock();return;}
      dockTrigger=tool;
      dockSection=tool.dataset.dockSection;
      setDockOpen(true);
      $('dockScroll').scrollTop=0;
      $('designDockTitle').focus();
    });
  }
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && state.step==='design' && dockOpen &&
        !$('demoDialog').open && !$('designStage').classList.contains('jcn-v3-focus'))closeDock();
  });
  setDockOpen(false);
  $('focusButton').onclick=()=>{const on=document.body.classList.toggle('focus-stage');$('focusButton').lastChild.textContent=on?' Normal View':' Focus View';};
  for(const button of document.querySelectorAll('[data-studio-view]')){
    button.addEventListener('click',()=>{draftPresentation=button.dataset.studioView;notifyDraft();});
  }
  for(const id of ['zoomPlus','zoomMinus','rotatePreview','movePreview','addView']) $(id).onclick=()=>{
    const commands={zoomPlus:'zoomIn',zoomMinus:'zoomOut',rotatePreview:'autoRotate',movePreview:'move',addView:'addView'};
    if(window.JCNStudio3D?.command) window.JCNStudio3D.command(commands[id]);
    else showToast('3D controls are initializing.');
  };
  $('resetPreview').onclick=()=>{
    window.JCNStudio3D?.command?.('reset');
    if(state.step!=='review')setView(state.step==='design'?activeSide():'front',false);
  };
  // Initial state
  renderCategories();renderShapes();resetProductUI();renderCatalog();state.placement='front';renderPlacement();setView('front',false);setQty(1);renderFitMethod();renderFitSummary();selectStep('shirt');loadCatalog();
})();
