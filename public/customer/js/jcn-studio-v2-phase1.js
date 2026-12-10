// JCN Personal Fit Studio 2.0 — Phase 1 selection controls, preview only.
(() => {
  const $ = id => document.getElementById(id);
  if (!$('shirtPanel') || !window.JCNStudio3DBridge) return;
  const API = ['127.0.0.1','localhost'].includes(location.hostname) && location.port === '5500'
    ? 'http://127.0.0.1:5000' : '';
  const money = x => new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'}).format(x);
  const ui = document.createElement('section');
  ui.className = 'jcn-v2-selection';
  ui.innerHTML = '<div class="jcn-v2-head"><strong>Size &amp; Color</strong></div>'+
    '<div class="jcn-v2-chips-block"><div class="jcn-v2-pick-head"><strong>Choose Size</strong></div><div class="jcn-v2-chips" id="jcnV2SizeChoices" role="group" aria-label="Select shirt size"></div></div>'+
    '<div class="jcn-v2-chips-block"><div class="jcn-v2-pick-head"><strong>Choose Color</strong></div><div class="jcn-v2-colors" id="jcnV2ColorChoices" role="group" aria-label="Select shirt color"></div></div>'+
    '<div class="jcn-v2-add"><label>Pieces <input id="jcnV2AddQty" type="number" min="1" max="30" step="1" value="1"></label>'+
    '<button type="button" id="jcnV2Add">+ Add Variant</button></div>'+
    '<div id="jcnV2Variants" class="jcn-v2-variants" aria-live="polite"></div>'+
    '<div class="jcn-v2-totals"><span>Total <b id="jcnV2Count">0 pcs</b></span><span><span id="jcnV2PriceLabel">Garment estimate</span> <b id="jcnV2Sum">₱0.00</b></span></div>'+
    '<button type="button" id="jcnV2Check" class="jcn-v2-check">Validate Garment Selection</button>'+
    '<p id="jcnV2Status" class="jcn-v2-status" role="status">No order is created or stock reserved.</p>'+
    '<details class="jcn-v2-chart"><summary>Size chart &amp; availability <span class="jcn-v2-expand-hint">View measurements</span></summary><div id="jcnV2Chart"></div></details>'+
    '<details class="jcn-v2-fabric"><summary>Fabric &amp; garment details</summary><p id="jcnV2Info">Select a product to see its description.</p></details>'+
    '<p class="jcn-v2-stock-basis">Each size shares stock across all colors.</p>';
  $('jcnStockHint').after(ui);
  const fitEntry=$('openBodyFit')?.parentElement;
  if(fitEntry) $('jcnV2SizeChoices').after(fitEntry);
  // Keep product browsing available, but let customers collapse the catalog after choosing.
  // This moves the size/color matrix above the fold without replacing the approved JCN layout.
  // The product catalog is a true on-demand chooser. It no longer consumes
  // permanent space in the Shirt editing workspace.
  const catalogPicker=document.createElement('dialog');
  catalogPicker.className='jcn-v2-browse';
  catalogPicker.id='jcnV2Browse';
  catalogPicker.setAttribute('aria-label','Choose JCN apparel');
  const pickerHeader=document.createElement('div');
  pickerHeader.className='jcn-v2-browse-head';
  const pickerTitle=document.createElement('strong');
  pickerTitle.textContent='Choose JCN apparel';
  const pickerClose=document.createElement('button');
  pickerClose.type='button';
  pickerClose.className='jcn-v2-browse-close';
  pickerClose.textContent='Close ×';
  pickerClose.addEventListener('click',()=>catalogPicker.close());
  pickerHeader.append(pickerTitle,pickerClose);
  catalogPicker.append(pickerHeader);
  for(const id of ['apparelCategoryFilter','demoProductList','productEmptyState']){
    const element=$(id);
    if(element)catalogPicker.append(element);
  }
  const filterRow=document.querySelector('.catalog-filter-row');
  if(filterRow)catalogPicker.insertBefore(filterRow,$('demoProductList'));
  document.body.append(catalogPicker);
  let catalogTrigger;
  catalogPicker.addEventListener('close',()=>catalogTrigger?.focus());
  const openCatalog=()=>{
    if(!catalogPicker.open){
      catalogTrigger=document.activeElement;
      if(typeof catalogPicker.showModal==='function') catalogPicker.showModal();
      else catalogPicker.setAttribute('open','');
    }
    $('catalogSearch')?.focus();
  };
  // Exposed for the selected apparel hero; the chooser is shared with this controller.
  window.JCNStudioPhase1OpenCatalog=openCatalog;
  window.JCNStudioPhase1CloseCatalog=()=>{
    if(catalogPicker.open)catalogPicker.close();
  };
  const state={catalog:new Map(),productId:null,items:[],revision:0,validated:false,checking:false,quote:null};
  // Read-only navigation gate for the focused shell. No order or payment state.
  window.JCNStudioPhase1State={
    canContinue:()=>Boolean(state.validated && state.items.length && selectedProduct()),
    snapshot:()=>({product_id:state.productId,variants:state.items.map(x=>({...x})),validated:state.validated}),
    sizeChart:()=>{
      const product=selectedProduct();
      const color=selection()?.color;
      return sizes(product).map(row=>({
        ...row,
        qty:stockFor(product,row.size,color)
      }));
    },
    refreshCatalog:load,
    validateSelection:checkSelection,
    validateFitSize,
    restoreVariants: saved=>{
      if (!saved?.product_id || saved.product_id!==selectedProduct()?.id ||
          !Array.isArray(saved.variants) || saved.variants.length>20) return;
      const variants=saved.variants;
      if (variants.some(x=>!x || typeof x.size!=='string' || typeof x.color!=='string' ||
        !Number.isInteger(x.quantity) || x.quantity<1) ||
        variants.reduce((total,x)=>total+x.quantity,0)>30 ||
        new Set(variants.map(x=>JSON.stringify([x.size,x.color.toLowerCase()]))).size!==variants.length) return;
      state.items=variants.map(({size,color,quantity})=>({size,color,quantity}));
      selectionEdited();
    }
  };
  const selection = () => window.JCNStudio3DBridge.selection();
  const selectedProduct = () => state.catalog.get(selection()?.id);
  const sizes = p => Array.isArray(p?.sizes)?p.sizes.map(s=>({
    size:String(s?.size||'').trim(),qty:Math.max(0,Math.floor(Number(s?.qty)||0)),
    length:Number(s?.length),width:Number(s?.width),sleeve:Number(s?.sleeve)
  })).filter(s=>s.size):[];
  const colors = p => Array.isArray(p?.colors) ? p.colors.map(color=>String(color).trim()).filter(Boolean) : [];
  const price = p => state.quote?.unit ?? p?.base_price ?? null;
  const subtotalText = p => price(p) === null ? '—' : money(state.quote?.subtotal ?? Math.round(price(p)*100)*all()/100);
  const availability = window.JCNVariantAvailability;
  const stockFor = (p,size,color) =>
    availability.stock(p,size,color);
  const remainingFor = (p,size,color,skip=-1) =>
    availability.remaining(p,size,color,state.items,skip);
  const used = (size,skip=-1) => state.items.reduce((n,x,i)=>n+(i!==skip&&x.size===size?x.quantity:0),0);
  const all = () => state.items.reduce((n,x)=>n+x.quantity,0);
  function say(message,type='neutral'){$('jcnV2Status').textContent=message;$('jcnV2Status').dataset.type=type;}
  function dirty(){
    state.revision++;
    state.validated=false;
    state.checking=false;
    state.quote=null;
  }
  function selectionEdited(){
    dirty();
    say(state.items.length?'Validate your selection to confirm stock and price.':'Choose a size and color, then add pieces.');
    refresh();
    window.dispatchEvent?.(new Event('jcn:studio-draft-change'));
  }
  // Phase 1 variants are the sole source of truth for the quantity shown in the summary.
  // Legacy single-item quantity is visual only and cannot create an order on this page.
  function refreshSummary(){
    const p=selectedProduct();
    const count=all();
    const uniqueSizes=[...new Set(state.items.map(item=>item.size))];
    const uniqueColors=[...new Set(state.items.map(item=>item.color))];
    $('summarySize').textContent=uniqueSizes.length===1?uniqueSizes[0]:uniqueSizes.length?uniqueSizes.length+' sizes':'Not selected';
    $('summaryColor').textContent=uniqueColors.length===1?uniqueColors[0]:uniqueColors.length?uniqueColors.length+' colors':'Not selected';
    $('qtySummary').textContent='×'+count;
    if($('jcnV2SummaryPieces'))$('jcnV2SummaryPieces').textContent=count;
    if($('jcnFocusSummaryToggle'))$('jcnFocusSummaryToggle').textContent='Summary · '+count;
    $('orderQty').value=String(count);
    $('garmentSubtotal').textContent=subtotalText(p);
    const label=$('garmentSubtotal').previousElementSibling;
    if(label)label.textContent=state.validated?'Garment-only subtotal':'Garment estimate';
    $('itemPrice').textContent=p&&price(p)!==null?money(price(p)):'—';
    $('increaseQty').disabled=true;
    $('decreaseQty').disabled=true;
    $('orderQty').readOnly=true;
    $('orderQty').setAttribute('aria-label','Total pieces from Shirt size and color variants');
    $('totalPrice').textContent='Pending';
  }
  function refresh(){
    const holder=$('jcnV2Variants'),p=selectedProduct();holder.replaceChildren();
    if(!state.items.length){const empty=document.createElement('p');empty.textContent='No sizes/colors added yet.';holder.append(empty);}
    state.items.forEach((v,i)=>{
      const row=document.createElement('div');row.className='jcn-v2-row';
      const desc=document.createElement('span');
      const available=stockFor(p,v.size,v.color)>0;
      desc.textContent=v.size+' · '+v.color+
        (available
            ? ' ('+
                (availability.exact(p)
                    ? 'variant stock '
                    : 'size stock ')+
                stockFor(p,v.size,v.color)+')'
            : ' - Out of Stock');
      const qty=document.createElement('input');qty.type='number';qty.min='1';qty.max='30';qty.step='1';qty.value=v.quantity;
      qty.setAttribute('aria-label','Quantity '+v.size+' '+v.color);
      qty.addEventListener('change',()=>{
        const n=Number(qty.value);
        const maxForSize=remainingFor(p,v.size,v.color,i);
        const maxTotal=30-all()+v.quantity;
        const max=Math.min(maxForSize,maxTotal);
        if(!Number.isInteger(n)||n<1||n>max){
          qty.value=v.quantity;
          say('Enter 1–'+max+' pieces for '+v.size+' / '+v.color+'.','error');
          return;
        }
        if(n===v.quantity)return;
        const wasFocused=document.activeElement===qty;
        v.quantity=n;selectionEdited();
        if(wasFocused)holder.children[i]?.children[1]?.focus();
      });
      const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Remove '+v.size+' '+v.color);
      remove.addEventListener('click',()=>{state.items.splice(i,1);selectionEdited();
        (holder.children[i]?.children[2] || holder.children[i-1]?.children[2] || $('jcnV2Add')).focus();});
      row.append(desc,qty,remove);holder.append(row);
    });
    $('jcnV2Count').textContent=all()+' pcs';
    $('jcnV2Sum').textContent=subtotalText(p);
    $('jcnV2PriceLabel').textContent=state.validated?'Garment subtotal':'Garment estimate';
    refreshAdd(p);
    $('jcnV2Check').disabled=!p||!state.items.length||state.checking;
    $('jcnV2Check').dataset.disabledReason=state.checking?'Checking garment stock and price…':'You need to add a variant first.';
    $('nextToDesign').disabled=!p||!state.items.length||!state.validated;
    $('nextToDesign').dataset.disabledReason='Validate your garment selection first.';
    document.body.dataset.jcnShirtValidated=String(Boolean(state.validated && state.items.length && p));
    $('nextToDesign').title=state.validated?'Continue to Design':'Add variants and validate selection before continuing';
    refreshSummary();
    renderRightVariants();
  }
  function refreshAdd(p){
    const size=$('shirtSize').value,color=$('shirtColor').value;
    const reason=!p || !sizes(p).some(row=>row.size===size) || !colors(p).includes(color)
      ? 'Choose your size and color first.'
      : remainingFor(p,size,color)<=0
        ? 'This size and color have no remaining stock.'
        : '';
    $('jcnV2Add').disabled=Boolean(reason);
    $('jcnV2Add').dataset.disabledReason=reason;
  }
  function renderRightVariants(){
    const summary=$('jcnV2RightVariants');
    if(!summary)return;
    summary.replaceChildren();
    if(!state.items.length){
      const hint=document.createElement('p');
      hint.textContent='Choose sizes and colors in Step 01.';
      summary.append(hint);
      return;
    }
    const label=document.createElement('strong');label.textContent='Selected size & color breakdown';
    summary.append(label);
    const list=document.createElement('ul');
    for(const item of state.items){
      const li=document.createElement('li');
      const name=document.createElement('span');name.textContent=item.size+' · '+item.color;
      const count=document.createElement('b');count.textContent=item.quantity+' pcs';
      li.append(name,count);list.append(li);
    }
    summary.append(list);
  }
  const SWATCHES={
    'black':'#18191b','white':'#eeeeeb','navy blue':'#233a56','red':'#b4363d',
    'maroon':'#733042','blue':'#3272a9','gray':'#888888','grey':'#888888',
    'army green':'#57684d','mustard':'#c99d39','pink':'#e8aeb7',
    'dark green':'#31543d','brown':'#815c45','mint':'#95c9ae','cream':'#e4ddc9',
    'rust':'#ab6141','taupe':'#a28b78','deep royal':'#305cc9'
  };
  function changeVariantChoice(id,value){
    const el=$(id);if(!el||el.value===value)return;
    el.value=value;
    // The legacy selector remains the authoritative 3D-bridge source.
    el.dispatchEvent(new Event('change',{bubbles:true}));
    const choices=$(id==='shirtSize'?'jcnV2SizeChoices':'jcnV2ColorChoices');
    choices.querySelector?.('[aria-pressed="true"]')?.focus();
  }
  function renderQuickOptions(p){
    const sizeBox=$('jcnV2SizeChoices'),colorBox=$('jcnV2ColorChoices');
    sizeBox.replaceChildren();colorBox.replaceChildren();
    if(!p)return;
    const selectedSize=$('shirtSize').value;
    const selectedColor=$('shirtColor').value;
    for(const item of sizes(p)){
      const button=document.createElement('button');
      button.type='button';button.textContent=item.size;
      button.className='jcn-v2-size-chip'+(item.size===selectedSize?' is-active':'');
      button.disabled=stockFor(p,item.size)<=0;

      if(button.disabled){
        button.textContent=item.size+' - Out of Stock';
      }
      button.setAttribute('aria-pressed',String(item.size===selectedSize));
      button.title=stockFor(p,item.size)>0
        ? stockFor(p,item.size)+' pieces in this size'
        : 'Out of Stock';
      button.addEventListener('click',()=>changeVariantChoice('shirtSize',item.size));
      sizeBox.append(button);
    }
    for(const color of colors(p)){
      const button=document.createElement('button');button.type='button';
      button.className='jcn-v2-color-chip'+(color===selectedColor?' is-active':'');
      const swatch=document.createElement('span');
      swatch.className='jcn-v2-swatch';swatch.style.background=SWATCHES[color.toLowerCase()]||'#777a7c';
      const name=document.createElement('span');

      const available=remainingFor(
          p,selectedSize,color
      );

      button.disabled=available<=0;

      name.textContent=color+
          (button.disabled ? ' - Unavailable' : '');

      button.title=available>0
          ? available+' more pieces available'
          : 'Unavailable for selected size';
      button.append(swatch,name);
      button.setAttribute('aria-pressed',String(color===selectedColor));
      button.addEventListener('click',()=>changeVariantChoice('shirtColor',color));
      colorBox.append(button);
    }
  }
  function chart(p){
    const box=$('jcnV2Chart');box.replaceChildren();
    if(!p){box.textContent='Select an apparel first.';return;}
    const table=document.createElement('table'),tr=table.createTHead().insertRow();
    for(const label of ['Size','Stock','Length','Flat width','Sleeve']){
      const th=document.createElement('th');th.textContent=label;tr.append(th);
    }
    const tbody=table.createTBody();
    for(const s of sizes(p)){
      const row=tbody.insertRow();
      [s.size,s.qty,s.length,s.width,s.sleeve].forEach((val,i)=>{
        const cell=row.insertCell();
        cell.textContent=i>=2?(Number.isFinite(val)&&val>0?val+' in':'—'):String(val);
      });
    }
    box.append(table);
    const info=document.createElement('small');info.textContent='— means measurements have not been configured by JCN staff.';box.append(info);
  }
  let renderedProduct=null;
  function sync(){
    const id=selection()?.id||null,p=selectedProduct();
    if(id!==state.productId){
      const cleared=state.items.length>0;
      state.productId=id;state.items=[];dirty();
      if(p)say(cleared?'Previous variants cleared. Choose sizes and colors for the new apparel.':'Choose a size and color, then add pieces.');
    }
    renderQuickOptions(p);
    refreshAdd(p);
    if(renderedProduct===p){
      refreshSummary();
      return;
    }
    renderedProduct=p;
    chart(p);
    $('jcnV2Info').textContent=p?(p.description||'Fabric composition, GSM and fit have not been configured for this garment.'):'Select an apparel to view its description.';
    refresh();
  }
  async function load(){
    say('Loading approved JCN products…');
    try{
      const products=await window.JCNStudio3DBridge.catalog();
      state.catalog=new Map(products.map(p=>[String(p.id),p]));
      sync();say(selectedProduct()?'Choose a size and color, then add pieces.':'No customizable apparel is available.');
    }catch(e){say('Could not load the apparel catalog. '+e.message,'error');}
  }
  $('jcnV2Add').addEventListener('click',()=>{
    const p=selectedProduct(),size=$('shirtSize').value,color=$('shirtColor').value;
    const quantity=Number($('jcnV2AddQty').value);
    if(!p||!colors(p).includes(color)||!Number.isInteger(quantity)||quantity<1){
      say('Choose a size and color and enter a positive whole number of pieces.','error');return;
    }
    const remaining=remainingFor(p,size,color);
    if(quantity>remaining){
      say(
        size+' / '+color+' has '+remaining+
        ' more pieces available'+
        (availability.exact(p)?'.':' in shared size stock.'),
        'error'
      );return;
    }
    if(all()+quantity>30){say('The preview supports up to 30 pieces.','error');return;}
    const exists=state.items.find(x=>x.size===size&&x.color.toLowerCase()===color.toLowerCase());
    if(!exists&&state.items.length>=20){say('The preview supports up to 20 size and color combinations.','error');return;}
    if(exists)exists.quantity+=quantity;
    else state.items.push({size,color,quantity});
    selectionEdited();
  });
  async function requestSelectionPreview(productId,variants,signal){
    const response=await fetch(API+'/api/customer/studio/selection-preview',{
      method:'POST',headers:{'Content-Type':'application/json'},signal,
      body:JSON.stringify({product_id:productId,variants})
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.valid)throw Error(data.message||'Garment availability could not be verified.');
    return data;
  }

  // Check the proposed picker choice without changing the customer's added variants.
  async function validateFitSize({productId,size,color},signal){
    const product=selectedProduct();
    if(!product || product.id!==productId || !colors(product).includes(color) || !stockFor(product,size,color)){
      throw Error('Choose an available size and color for the selected garment.');
    }
    await requestSelectionPreview(productId,[{size,color,quantity:1}],signal);
  }

  async function checkSelection(){
    const p=selectedProduct();if(!p||!state.items.length||state.checking)return false;

    for(const [index,item] of state.items.entries()){
      if(item.quantity>remainingFor(
          p,item.size,item.color,index
      )){
        dirty();
        refresh();
        say(
          'Stock changed. Review '+item.size+
          ' / '+item.color+' before continuing.',
          'error'
        );
        return false;
      }
    }
    dirty();
    const revision=state.revision;
    state.checking=true;
    refresh();
    say('Validating live garment stock and base price…');
    try{
      const data=await requestSelectionPreview(p.id,state.items.map(x=>({...x})));
      if(revision!==state.revision)return false;
      state.quote={subtotal:data.garment_subtotal,unit:data.garment_subtotal/data.total_quantity};
      state.validated=true;
      say('Validated '+data.total_quantity+' garments. Garment-only subtotal: '+money(data.garment_subtotal)+'. Stock is not reserved.','success');
    }catch(e){if(revision===state.revision){state.validated=false;say('Validation failed: '+e.message+'.','error');}}
    if(revision!==state.revision)return false;
    state.checking=false;refresh();
    return state.validated;
  }
  $('jcnV2Check').addEventListener('click',checkSelection);
  $('reviewButton').disabled=true;
  $('reviewButton').textContent='Add to Cart — unavailable';
  $('reviewButton').dataset.disabledReason='Final customization pricing and approval are not available yet.';
  $('reviewButton').title='Studio checkout requires an approved print quote and the exact approved proof.';
  window.addEventListener('jcn:studio3d-selection',sync);
  // Prevent the old one-size quantity control from overwriting a multi-variant summary.
  for(const id of ['increaseQty','decreaseQty','orderQty']){
    const old=$(id);
    old.setAttribute('title','Edit quantities in Step 01 · Size & Color Matrix');
  }
  refresh();
  load();
})();
