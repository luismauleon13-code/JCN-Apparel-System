// JCN Personal Fit Studio 2.0 — Phase 1 selection controls, preview only.
(() => {
  const $ = id => document.getElementById(id);
  if (!$('shirtPanel') || !window.JCNStudio3DBridge) return;
 const API = "";
  const money = x => new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'}).format(x);
  const ui = document.createElement('section');
  ui.className = 'jcn-v2-selection';
  ui.innerHTML = '<div class="jcn-v2-head"><strong>Size &amp; Color</strong></div>'+
    '<div class="jcn-v2-chips-block"><div class="jcn-v2-pick-head"><strong>Select Size</strong></div><div class="jcn-v2-chips" id="jcnV2SizeChoices" role="group" aria-label="Select shirt size"></div></div>'+
    '<div class="jcn-v2-chips-block"><div class="jcn-v2-pick-head"><strong>Select Color</strong></div><div class="jcn-v2-colors" id="jcnV2ColorChoices" role="group" aria-label="Select shirt color"></div></div>'+
    '<div id="jcnNewVariant"><label for="jcnV2AddQty" class="jcn-quantity-label">Quantity</label>'+
    '<div class="jcn-v2-add"><div class="jcn-quantity">'+
    '<button type="button" id="jcnQtyLess" aria-label="Decrease quantity">−</button>'+
    '<input id="jcnV2AddQty" type="number" inputmode="numeric" min="1" max="30" step="1" value="1" aria-describedby="jcnQtyHint">'+
    '<button type="button" id="jcnQtyMore" aria-label="Increase quantity">+</button></div>'+
    '<button type="button" id="jcnV2Add">Add to Selection</button></div></div><small id="jcnQtyHint" role="status"></small><h4>Your Selection</h4>'+
    '<div id="jcnV2Variants" class="jcn-v2-variants" aria-live="polite"></div>'+
    '<div class="jcn-v2-totals"><span>Total Quantity <b id="jcnV2Count">0 pcs</b></span><span><span id="jcnV2PriceLabel">Estimated Subtotal</span> <b id="jcnV2Sum">₱0.00</b></span></div>'+
    '<button type="button" id="jcnV2Check" class="jcn-v2-check">Confirm Selection</button>'+
    '<p id="jcnV2Status" class="jcn-v2-status" role="status">No order is created or stock reserved.</p>'+
    '<details class="jcn-v2-chart"><summary>Size Guide &amp; Availability <span class="jcn-v2-expand-hint">View measurements</span></summary><div id="jcnV2Chart"></div></details>'+
    '<details class="jcn-v2-fabric"><summary>Product Details</summary><p id="jcnV2Info">Select a product to see its description.</p><div id="jcnGarmentSpecs"></div></details>'+
    '<p class="jcn-v2-stock-basis">Final stock and pricing are confirmed at checkout.</p>';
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
    swatch:color=>SWATCHES[String(color).trim().toLowerCase()],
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
  const quantityText = count => count+(count===1?' pc':' pcs');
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
    say(state.items.length?'Confirm your selection to check stock and price.':'Select a size, color and quantity to continue.');
    renderQuickOptions(selectedProduct());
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
    if(label)label.textContent=state.validated?'Garment Subtotal':'Estimated Subtotal';
    $('itemPrice').textContent=p&&price(p)!==null?money(price(p)):'—';
    $('increaseQty').disabled=true;
    $('decreaseQty').disabled=true;
    $('orderQty').readOnly=true;
    $('orderQty').setAttribute('aria-label','Total quantity');
    $('totalPrice').textContent='Pending';
  }
  function refresh(){
    const holder=$('jcnV2Variants'),p=selectedProduct();holder.replaceChildren();
    if(!state.items.length){const empty=document.createElement('p');empty.textContent='No items selected yet.';holder.append(empty);}
    state.items.forEach((v,i)=>{
      const row=document.createElement('div');row.className='jcn-v2-row';
      const desc=document.createElement('span');
      const limit=Math.min(remainingFor(p,v.size,v.color,i),30-all()+v.quantity);
      desc.textContent=v.size+' · '+v.color;
      const hint=document.createElement('small');
      hint.textContent=limit<v.quantity ? 'Check stock' : limit===v.quantity
        ? (all()>=30?'Design limit reached':'All available stock selected')
        : (limit-v.quantity)+' more available';
      desc.append(hint);
      const qty=document.createElement('input');
      qty.type='number';
      qty.min='1';
      qty.max=String(limit);
      qty.step='1';
      qty.value=v.quantity;
      qty.inputMode='numeric';
      qty.setAttribute('aria-label','Quantity '+v.size+' '+v.color);
      qty.addEventListener('change',()=>{
        const n=Number(qty.value);
        const maxForSize=remainingFor(p,v.size,v.color,i);
        const maxTotal=30-all()+v.quantity;
        const max=Math.min(maxForSize,maxTotal);
        if(!Number.isInteger(n)||n<1||n>max){
          qty.value=v.quantity;
          say(max ? 'Enter a quantity from 1 to '+max+' for '+v.size+' / '+v.color+'.' : 'Remove this unavailable item to continue.','error');
          return;
        }
        if(n===v.quantity)return;
        const wasFocused=document.activeElement===qty;
        v.quantity=n;selectionEdited();
        if(wasFocused)holder.children[i]?.children[1]?.children[1]?.focus();
      });
      const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Remove '+v.size+' '+v.color);
      remove.addEventListener('click',()=>{state.items.splice(i,1);selectionEdited();
        (holder.children[i]?.children[2] || holder.children[i-1]?.children[2] || $('jcnV2Add')).focus();});
      const controls=document.createElement('div');
      controls.className='jcn-quantity';
      function adjust(delta){
        const button=document.createElement('button');
        button.type='button';
        button.textContent=delta<0?'−':'+';
        button.setAttribute('aria-label',(delta<0?'Decrease ':'Increase ')+v.size+' '+v.color+' quantity');
        button.disabled=delta<0?v.quantity<=1:v.quantity>=limit;
        button.addEventListener('click',()=>{
          const value=v.quantity+delta;
          if(value<1 || value>limit || state.items[i]!==v)return;
          v.quantity=value;
          selectionEdited();
          const target=holder.children[i].children[1].children[delta<0?0:2];
          (target.disabled?holder.children[i].children[1].children[1]:target).focus();
        });
        return button;
      }
      controls.append(adjust(-1),qty,adjust(1));
      row.append(desc,controls,remove);
      holder.append(row);
    });
    $('jcnV2Count').textContent=quantityText(all());
    $('jcnV2Sum').textContent=subtotalText(p);
    $('jcnV2PriceLabel').textContent=state.validated?'Garment Subtotal':'Estimated Subtotal';
    refreshAdd(p);
    $('jcnV2Check').disabled=!p||!state.items.length||state.checking;
    $('jcnV2Check').dataset.disabledReason=state.checking?'Checking garment stock and price…':'Select a size, color and quantity to continue.';
    $('nextToDesign').disabled=!p||!state.items.length||!state.validated;
    $('nextToDesign').dataset.disabledReason='Confirm your selection to continue.';
    document.body.dataset.jcnShirtValidated=String(Boolean(state.validated && state.items.length && p));
    $('nextToDesign').title=state.validated?'Continue to Customize':'Add an item and confirm your selection.';
    refreshSummary();
    renderRightVariants();
    window.dispatchEvent?.(new Event('jcn:studio-selection-updated'));
  }
  function refreshAdd(p){
    const size=$('shirtSize').value,color=$('shirtColor').value;
    const field=$('jcnV2AddQty');
    const valid=p && sizes(p).some(row=>row.size===size) && colors(p).includes(color);
    const limit=valid?Math.min(30-all(),remainingFor(p,size,color)):0;
    const amount=Number(field.value);
    const duplicate=state.items.some(item=>item.size===size && item.color.toLowerCase()===color.toLowerCase());
    let reason='';
    if(!valid)reason='Select a size and color first.';
    else if(all()>=30)reason='You have selected the maximum of 30 items.';
    else if(!duplicate && state.items.length>=20)reason='You can select up to 20 size and color combinations.';
    else if(!limit)reason='No more available in this selection. Choose another size or color.';
    else if(!Number.isInteger(amount) || amount<1 || amount>limit)reason='Enter a quantity from 1 to '+limit+'.';
    field.max=String(Math.max(1,limit));
    $('jcnQtyLess').disabled=!limit || amount<=1;
    $('jcnQtyMore').disabled=!limit || amount>=limit;
    // The quantity editor moves to the selected row once a combination is added.
    $('jcnNewVariant').hidden=duplicate;
    $('jcnQtyHint').textContent=duplicate
      ? 'Edit the quantity below or select another size or color.'
      : reason || 'Up to '+limit+' available to add'+(availability.exact(p)?'.':' across colors in this size.');
    $('jcnV2Add').disabled=Boolean(reason);
    $('jcnV2Add').dataset.disabledReason=reason;
  }
  const quantityInput=$('jcnV2AddQty');
  quantityInput.addEventListener('input',()=>refreshAdd(selectedProduct()));
  for(const [id,delta] of [['jcnQtyLess',-1],['jcnQtyMore',1]]){
    $(id).addEventListener('click',()=>{
      const current=Math.floor(Number(quantityInput.value)) || 0;
      quantityInput.value=String(Math.min(Number(quantityInput.max),Math.max(1,current+delta)));
      refreshAdd(selectedProduct());
    });
  }
  function renderRightVariants(){
    const summary=$('jcnV2RightVariants');
    if(!summary)return;
    summary.replaceChildren();
    if(!state.items.length){
      const hint=document.createElement('p');
      hint.textContent='No items selected yet.';
      summary.append(hint);
      return;
    }
    const label=document.createElement('strong');label.textContent='Size, color and quantity';
    summary.append(label);
    const list=document.createElement('ul');
    for(const item of state.items){
      const li=document.createElement('li');
      const name=document.createElement('span');name.textContent=item.size+' · '+item.color;
      const count=document.createElement('b');count.textContent=quantityText(item.quantity);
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

      button.disabled=available<=0 && !state.items.some(item=>item.size===selectedSize && item.color===color);

      name.textContent=color+
          (button.disabled ? ' - Unavailable' : '');

      button.title=available>0
          ? available+' more pieces available'
          : button.disabled?'Unavailable for selected size':'Already in your selection';
      button.append(swatch,name);
      button.setAttribute('aria-pressed',String(color===selectedColor));
      button.addEventListener('click',()=>changeVariantChoice('shirtColor',color));
      colorBox.append(button);
    }
  }
  function chart(p){
    const box=$('jcnV2Chart');box.replaceChildren();
    if(!p){box.textContent='Select a product first.';return;}
    if(!window.JCNGarmentDetails){
      box.textContent='The size guide could not load. Refresh the page to try again.';
      return;
    }
    const selectedColor=availability.exact(p)?$('shirtColor').value:undefined;
    window.JCNGarmentDetails.sizeGuide(box,sizes(p),{
      label:selectedColor?'Stock in '+selectedColor:'Stock',
      read:size=>stockFor(p,size,selectedColor)
    });
  }
  let renderedProduct=null;
  function sync(){
    const id=selection()?.id||null,p=selectedProduct();
    if(id!==state.productId){
      const cleared=state.items.length>0;
      state.productId=id;state.items=[];dirty();
      if(p)say(cleared?'Choose sizes and colors for the new product.':'Select a size, color and quantity to continue.');
    }
    renderQuickOptions(p);
    refreshAdd(p);
    if(renderedProduct!==p || availability.exact(p))chart(p);
    if(renderedProduct===p){
      refreshSummary();
      return;
    }
    renderedProduct=p;
    window.JCNGarmentDetails?.specifications($('jcnGarmentSpecs'),p);
    $('jcnV2Info').textContent=p?(p.description||'Product details are currently unavailable.'):'Select a product to view its description.';
    refresh();
  }
  async function load(){
    say('Loading approved JCN products…');
    try{
      const products=await window.JCNStudio3DBridge.catalog();
      state.catalog=new Map(products.map(p=>[String(p.id),p]));
      sync();say(selectedProduct()?'Select a size, color and quantity to continue.':'No customizable apparel is available.');
    }catch(e){say('Could not load products. Refresh the page to try again.','error');}
  }
  $('jcnV2Add').addEventListener('click',()=>{
    const p=selectedProduct(),size=$('shirtSize').value,color=$('shirtColor').value;
    const quantity=Number($('jcnV2AddQty').value);
    if(!p||!sizes(p).some(item=>item.size===size)||!colors(p).includes(color)||!Number.isInteger(quantity)||quantity<1){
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
    if(all()+quantity>30){say('You can select up to 30 items per design.','error');return;}
    const exists=state.items.find(x=>x.size===size&&x.color.toLowerCase()===color.toLowerCase());
    if(!exists&&state.items.length>=20){say('You can select up to 20 size and color combinations.','error');return;}
    if(exists)exists.quantity+=quantity;
    else state.items.push({size,color,quantity});
    quantityInput.value='1';
    const fromAdd=document.activeElement===$('jcnV2Add');
    selectionEdited();
    if(fromAdd){
      const index=state.items.findIndex(v=>v.size===size && v.color===color);
      $('jcnV2Variants').children[index]?.children[1]?.children[1]?.focus({preventScroll:true});
    }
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
    say('Checking stock and price…');
    try{
      const data=await requestSelectionPreview(p.id,state.items.map(x=>({...x})));
      if(revision!==state.revision)return false;
      if(data.total_quantity!==all() || !Number.isFinite(data.garment_subtotal) || data.garment_subtotal<0){
        throw Error('Price could not be confirmed. Please try again.');
      }
      state.quote={subtotal:data.garment_subtotal,unit:data.garment_subtotal/data.total_quantity};
      state.validated=true;
      say('Selection confirmed. Printing is priced separately.','success');
    }catch(e){if(revision===state.revision){state.validated=false;say('Could not confirm your selection. '+e.message,'error');}}
    if(revision!==state.revision)return false;
    state.checking=false;refresh();
    return state.validated;
  }
  $('jcnV2Check').addEventListener('click',checkSelection);
  $('reviewButton').disabled=true;
  $('reviewButton').textContent='Add to Cart — unavailable';
  $('reviewButton').dataset.disabledReason='Send your design for approval before adding it to your cart.';
  $('reviewButton').title='Studio checkout requires an approved print quote and the exact approved proof.';
  window.addEventListener('jcn:studio3d-selection',sync);
  // Prevent the old one-size quantity control from overwriting a multi-variant summary.
  for(const id of ['increaseQty','decreaseQty','orderQty']){
    const old=$(id);
    old.setAttribute('title','Edit quantities under Your Selection.');
  }
  refresh();
  load();
})();
