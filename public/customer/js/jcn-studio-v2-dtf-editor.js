(() => {
  const get=id=>document.getElementById(id);
  const panel=get('jcnDtfPanel');
  if(!panel)return;
  const {JCNStudioDTF:dtf,JCNStudioDesign:design,JCNStudio3DBridge:bridge}=window;
  const typeSelect=get('jcnDtfType'), guideNode=get('jcnDtfGuide'), stage=get('designStage');
  const safeNode=get('jcnDtfSafeGuide');
  const warning=get('jcnDtfBoundary'), canvas=document.createElement('canvas').getContext('2d');
  const money=new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP',maximumFractionDigits:0});
  const length=new Intl.NumberFormat('en-PH',{maximumFractionDigits:2});
  let quote, optionKey, frameKey;
  const resize=get('jcnDtfResize'), resizeStatus=get('jcnDtfResizeStatus');

  function resultForProduct(){
    const product=bridge.selection();
    return quote && product && quote.garment.id===product.id && quote.garment.modelId===product.modelId ? quote : null;
  }
  function areaFor(side){
    const product=bridge.selection();
    return resultForProduct()?.areas.find(area=>area.side===side && area.size===product.size &&
      area.color.toLowerCase()===product.color.toLowerCase());
  }
  function guide(side){
    const printing=design.printing();
    const type=dtf.find(printing[side]);
    const area=areaFor(side);
    if(!type)return null;
    const calibrated=dtf.calibratedPlacement(area,bridge.selection(),type,side);
    if(calibrated && printing.version===dtf.version)return calibrated;
    return dtf.draftGuide(type, side);
  }
  function safeGuide(side){
    const area=areaFor(side),type=dtf.find(design.printing()[side]);
    return design.printing().version===dtf.version && dtf.calibratedPlacement(area,bridge.selection(),type,side) ? area.safeArea.frame : null;
  }
  function setGuide(node,frame){
    node.hidden=!frame;
    if(!frame)return;
    node.style.left=frame.left+'%';
    node.style.top=frame.top+'%';
    node.style.width=(frame.right-frame.left)+'%';
    node.style.height=(frame.bottom-frame.top)+'%';
  }
  function measurements(){
    return resultForProduct()?.areas.filter(area=>area.calibrationStatus!=='preview_only').map(area=>area.measurement).filter(Boolean);
  }
  function setText(element,message){
    if(element.textContent!==message)element.textContent=message;
  }
  function render(){
    panel.hidden=bridge.step()!=='design';
    warning.hidden=true;
    if(panel.hidden)return;
    const side=design.side(), printing=design.printing(), id=printing[side];
    const type=dtf.find(id), frame=guide(side), area=areaFor(side), safe=safeGuide(side);
    const calibrated=printing.version===dtf.version && Boolean(dtf.calibratedPlacement(area,bridge.selection(),type,side));
    resize.textContent=calibrated?'Fit selected artwork to print format':'Fit selected artwork to draft guide';
    resize.disabled=!type || !design.selection().length;
    resize.dataset.disabledReason=!type?'Choose a DTF format first.':'Select artwork first.';
    resize.dataset.physical=String(calibrated);
    const ordered=window.JCNStudioPhase1State.snapshot().variants;
    const availability=resultForProduct()?.areas.filter(item=>item.side===side &&
      ordered.some(row=>row.size===item.size && row.color.toLowerCase()===item.color.toLowerCase()))??[];
    const key=JSON.stringify([side,ordered.length,availability.map(item=>[item.size,item.color,item.availableTypeIds,item.tooLarge])]);
    if(key!==optionKey){
      optionKey=key;
      typeSelect.replaceChildren(new Option('Choose a print type',''));
      for(const item of dtf.formats){
        const intrinsic=dtf.eligible(item,side);
        const tooLarge=availability.find(row=>row.tooLarge?.includes(item.id));
        const refused=availability.find(row=>row.availableTypeIds && !row.availableTypeIds.includes(item.id));
        const fit=!intrinsic?'Unavailable here':tooLarge?`Too large for ${tooLarge.size}`:refused?`Unavailable for ${refused.size}`:
          availability.length===ordered.length && availability.length && availability.every(row=>row.availableTypeIds)
            ? 'Verified':'Calibration Pending';
        const label=`${item.name} · ${item.widthIn}″ × ${item.heightIn}″ · ${money.format(item.unitCents/100)} · ${fit}`;
        const option=new Option(label,item.id);
        option.disabled=!intrinsic || Boolean(refused);
        typeSelect.add(option);
      }
    }
    typeSelect.value=id??'';
    setText(get('jcnDtfSide'),side==='front'?'Front':'Back');
    setGuide(guideNode,frame);
    setGuide(safeNode,safe);
    stage.dataset.dtfGuide=frame||safe?'visible':'none';
    let boxes=[];
    if(frame||safe){
      guideNode.dataset.verified=String(frame?.verified??false);
      if(canvas)boxes=bridge.layers()[side].filter(layer=>!layer.hidden && bridge.artwork.transform(layer).opacity>0)
        .map(layer=>bridge.artwork.footprint(canvas,layer,layer.sourcePixels))
        .filter(Boolean).map(bridge.artwork.axisBounds);
    }
    const outside=Boolean((frame||safe) && boxes.some(box=>!dtf.fits(box,frame??safe)));
    guideNode.dataset.outside=String(outside);
    const nextFrameKey=JSON.stringify([side,guide('front'),guide('back'),safeGuide('front'),safeGuide('back'),outside]);
    if(frameKey!==nextFrameKey){
      frameKey=nextFrameKey;
      window.dispatchEvent(new Event('jcn:studio-print-guides'));
    }
    setText(get('jcnDtfFormat'),type?`Maximum ${type.widthIn}″ W × ${type.heightIn}″ H · ${money.format(type.unitCents/100)} per print`:
      'Choose a format for each side you want printed.');
    const fitNotes=[];
    if(printing.version!==dtf.version)fitNotes.push('Reselect this side to use the current DTF rates.');
    if(safe){
      const widthIn=(safe.right-safe.left)/100*area.measurement.widthCm/2.54;
      const heightIn=(safe.bottom-safe.top)/100*area.measurement.heightCm/2.54;
      fitNotes.push(`Calibrated for ${area.size} / ${area.color} · Safe area ${length.format(widthIn)}″ W × ${length.format(heightIn)}″ H.`);
      if(frame?.verified)fitNotes.push(area.placements[type.id].location+'.');
      else if(type)fitNotes.push('This format has no approved placement for the previewed variant.');
      if(boxes.length){
        const extent=(max,min,ratio)=>(Math.max(...boxes.map(box=>box[max]))-Math.min(...boxes.map(box=>box[min])))*ratio;
        const width=extent('right','left',widthIn/(safe.right-safe.left));
        const height=extent('bottom','top',heightIn/(safe.bottom-safe.top));
        fitNotes.push(`All visible artwork bounds: ${length.format(width)}″ W × ${length.format(height)}″ H.`);
      }
    }else fitNotes.push(type?type.location+' · Calibration Pending. Draft guide.':'Calibration Pending · Verify the garment chart with JCN staff.');
    fitNotes.push('Prices are reference amounts, pending final server quotation. Dimensions describe the format boundary, not a stretched image.');
    if(area?.calibrationStatus==='preview_only')fitNotes.push('Local garment preview only.');
    const blocked=type && availability.find(row=>row.availableTypeIds && !row.availableTypeIds.includes(type.id));
    setText(get('jcnDtfFit'),fitNotes.join(' '));
    if(outside || blocked){
      const notes=[];
      if(blocked)notes.push(`Selected format unavailable for ${blocked.size} / ${blocked.color}. Choose an approved format.`);
      if(outside)notes.push(frame?.verified?'Artwork exceeds the selected DTF print area. Adjust it or choose another supported format.'
        :safe?'Artwork exceeds the calibrated garment safe area.':'Artwork exceeds the draft format guide. Adjust it before production verification.');
      setText(warning,notes.join(' '));
      warning.hidden=false;
    }
  }

  function resizeSelected(){
    render();
    const side=design.side(), frame=guide(side), physical=resize.dataset.physical==='true';
    const selection=design.selection();
    const layers=bridge.layers()[side];
    const items=selection.map(selected=>{
      const layer=layers.find(item=>item.id===selected.id);
      const footprint=layer && bridge.artwork.footprint(canvas,layer,layer.sourcePixels);
      return {layer,box:footprint && bridge.artwork.axisBounds(footprint)};
    });
    const result=dtf.fitArtwork(items,frame,{physical});
    if(result.reason){resizeStatus.textContent=result.reason;return;}
    if(selection.length>1 && !window.confirm(`Resize all ${selection.length} selected layers as one print group?`))return;
    if(design.applyPrintTransforms(result.transforms))resizeStatus.textContent=physical
      ? 'Selected artwork fitted proportionally inside the calibrated format. Actual artwork may be smaller than its bounding area. Production checks still apply.'
      : 'Draft preview resized only. Physical inches and DPI remain unverified until garment calibration is available.';
  }
  resize.addEventListener('click',resizeSelected);
  typeSelect.addEventListener('change',()=>{
    design.setPrintType(typeSelect.value||null);
    resizeStatus.textContent='';
    if(typeSelect.value && design.selection().length)resizeSelected();
  });
  window.addEventListener('jcn:studio-price-result',event=>{quote=event.detail;render();});
  for(const event of ['jcn:studio3d-step','jcn:studio3d-layers','jcn:studio3d-selection','jcn:studio3d-print-type','jcn:studio-draft-presentation']){
    window.addEventListener(event,render);
  }
  window.JCNStudioDTFEditor={guide,safeGuide,measurements};
  render();
})();
