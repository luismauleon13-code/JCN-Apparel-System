(() => {
  const get = id => document.getElementById(id);
  const design = window.JCNStudioDesign;
  const artwork = window.JCNStudioArtwork;
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const tags = new Set(['svg','g','path','rect','circle','ellipse','line','polygon','polyline']);
  const numbers = new Set('x y x1 y1 x2 y2 width height cx cy r rx ry stroke-width opacity fill-opacity stroke-opacity'.split(' '));
  const numeric = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
  const paint = /^(none|#[a-f\d]{3,8}|[a-z]{1,24})$/i;
  const names = {stripes:'Stripes',dots:'Dot grid',diamond:'Diamond',ring:'Ring'};

  function safeSvg(source) {
    if (/<!\s*(DOCTYPE|ENTITY)/i.test(source)) throw new Error('Document declarations are not supported.');
    const root = new DOMParser().parseFromString(source,'image/svg+xml').documentElement;
    if (root.localName!=='svg' || root.namespaceURI!==svgNamespace || root.querySelectorAll('*').length>750) {
      throw new Error('Choose an SVG with up to 750 vector elements.');
    }
    const view = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number) ??
      [0,0,...['width','height'].map(name=>Number(root.getAttribute(name)))];
    if (view.length!==4 || view.some(value=>!Number.isFinite(value)||Math.abs(value)>100000) ||
      view[2]<1 || view[3]<1) throw new Error('The SVG needs a valid viewBox or width and height.');
    function copy(node) {
      if (node.namespaceURI!==svgNamespace || !tags.has(node.localName) || (node!==root && node.localName==='svg')) {
        throw new Error('This SVG contains unsupported content.');
      }
      const dest=document.createElementNS(svgNamespace,node.localName);
      for (const {name,value,namespaceURI} of node.attributes) {
        if (node===root && ['xmlns','viewBox','width','height'].includes(name)) continue;
        const allowed = numbers.has(name) ? numeric.test(value) && Math.abs(Number(value))<=100000 :
          ['fill','stroke'].includes(name) ? paint.test(value) :
          name==='d' ? /^[MmLlHhVvCcSsQqTtAaZzEe0-9.,+\-\s]+$/.test(value) :
          name==='points' ? /^[0-9Ee.,+\-\s]+$/.test(value) :
          name==='transform' ? /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([0-9Ee.,+\-\s]+\)\s*)+$/.test(value) :
          name==='fill-rule' ? ['evenodd','nonzero'].includes(value) :
          name==='stroke-linejoin' ? ['round','bevel','miter'].includes(value) :
          name==='stroke-linecap' && ['round','butt','square'].includes(value);
        if (namespaceURI || !allowed || value.length>24000) throw new Error('Unsupported SVG attributes or external references.');
        dest.setAttribute(name,value);
      }
      for (const child of node.childNodes) {
        if (child.nodeType===1) dest.append(copy(child));
        else if (![3,8].includes(child.nodeType) || (child.nodeType===3 && child.textContent.trim())) throw new Error('Unsupported SVG content.');
      }
      return dest;
    }
    const svg=copy(root);
    const scale=1536/Math.max(view[2],view[3]);
    svg.setAttribute('viewBox',view.join(' '));
    svg.setAttribute('width',Math.max(1,Math.round(view[2]*scale)));
    svg.setAttribute('height',Math.max(1,Math.round(view[3]*scale)));
    return new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'});
  }

  async function prepareImage(file) {
    if (!file.size || file.size>3_000_000) throw new Error('Choose a file up to 3 MB.');
    if (file.type==='image/svg+xml' || /\.svg$/i.test(file.name)) {
      const url=URL.createObjectURL(safeSvg(await file.text()));
      try {
        const image=new Image();
        image.src=url;
        await image.decode();
        const canvas=document.createElement('canvas');
        canvas.width=image.naturalWidth;
        canvas.height=image.naturalHeight;
        canvas.getContext('2d').drawImage(image,0,0);
        const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        if (!png || png.size>3_000_000) throw new Error('The rasterized SVG exceeds 3 MB.');
        return png;
      } finally { URL.revokeObjectURL(url); }
    }
    const header=new Uint8Array(await file.slice(0,12).arrayBuffer());
    const ascii=(from,to)=>String.fromCharCode(...header.slice(from,to));
    const png=[137,80,78,71,13,10,26,10].every((value,index)=>header[index]===value);
    const jpeg=header[0]===255 && header[1]===216 && header[2]===255;
    const webp=ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP';
    if (!(file.type==='image/png' && png || file.type==='image/jpeg' && jpeg || file.type==='image/webp' && webp)) {
      throw new Error('Choose a valid PNG, JPEG, WebP or supported SVG.');
    }
    return file;
  }

  const textFields={
    size:['Type size',16,100,42],weight:['Weight',['400','600','700','900'],'700'],
    spacing:['Letter spacing',-2,14,0],outline:['Outline width',0,8,1.5],
    outlineColor:['Outline color','#ffffff'],shadow:['Shadow blur',0,12,0],
    align:['Alignment',['left','center','right'],'center'],curve:['Single-line curve',-65,65,0]
  };
  const imageFields={left:['Crop left %',0,40,0],top:['Crop top %',0,40,0],right:['Crop right %',0,40,0],
    bottom:['Crop bottom %',0,40,0],brightness:['Brightness %',50,150,100],saturation:['Saturation %',0,200,100]};
  const exactFields={x:['Center X %',0,100,50],y:['Center Y %',0,100,50],
    scale:['Scale %',35,220,100],rotate:['Rotation °',-180,180,0]};
  const active=()=>design.selection().find(layer=>layer.id===design.selected()?.id);

  function button(parent,label,action) {
    const item=document.createElement('button');
    item.type='button';
    item.textContent=label;
    item.addEventListener('click',action);
    parent.append(item);
    return item;
  }
  function grid(parent) {
    const value=document.createElement('div');
    value.className='jcn-tool-grid';
    parent.append(value);
    return value;
  }
  function buildFields(parent,fields,prefix,onChange) {
    return Object.fromEntries(Object.entries(fields).map(([key,[name,type,max,fallback]])=>{
      const label=document.createElement('label');
      label.textContent=name;
      const field=document.createElement(Array.isArray(type)?'select':'input');
      if (Array.isArray(type)) type.forEach(option=>field.add(new Option(option,option)));
      else if (typeof type==='string') field.type='color';
      else {
        field.type='number';field.min=type;field.max=max;field.step=prefix==='jcnExact'||key==='outline'?'0.1':'1';
      }
      field.value=Array.isArray(type)?max:fallback??type;
      field.defaultValue=field.value;
      field.id=prefix+key[0].toUpperCase()+key.slice(1);
      field.dataset.numeric=String(field.type==='number'||key==='weight');
      field.addEventListener('change',()=>{
        if (field.checkValidity() && field.value!=='') onChange(key,field.dataset.numeric==='true'?Number(field.value):field.value);
        sync();
      });
      label.append(field);
      parent.append(label);
      return [key,field];
    }));
  }
  function values(fields) {
    return Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.dataset.numeric==='true'?Number(field.value):field.value]));
  }
  const typeFields=buildFields(grid(get('textAccordion').querySelector('.detail-inner')),textFields,'jcnText',(key,value)=>{
    const layer=active();
    if(layer?.kind==='text')design.update({style:{...(layer.style??values(typeFields)),[key]:value}});
  });
  const imagePanel=grid(get('artworkAccordion').querySelector('.detail-inner'));
  const imageControls=buildFields(imagePanel,imageFields,'jcnImage',(key,value)=>{
    const layer=active();
    if(layer?.kind!=='image')return;
    const field=['brightness','saturation'].includes(key)?'adjust':'crop';
    design.update({[field]:{...layer[field],[key]:value}});
  });
  const exactControls=buildFields(grid(get('elementProperties')),exactFields,'jcnExact',(key,value)=>design.update({[key]:value}));
  const precision=grid(get('inspectorBody'));
  for (const [id,title] of [['jcnSnapArtwork','Snap to center and safe area'],['jcnAlignmentGuides','Show center guides']]) {
    const label=document.createElement('label');
    const check=document.createElement('input');
    check.type='checkbox';check.id=id;
    label.append(check,document.createTextNode(title));
    precision.append(label);
    check.addEventListener('change',()=>window.dispatchEvent(new Event('jcn:studio3d-layers')));
  }
  const elementPanel=get('elementsAccordion').querySelector('.detail-inner');
  const vectorGrid=grid(elementPanel);
  for (const [key,name] of Object.entries(names)) button(vectorGrid,name,()=>design.addVector(key));
  const templates=grid(elementPanel);
  button(templates,'Studio mark template',()=>design.addTemplate('studio-mark'));
  button(templates,'Atelier stripe template',()=>design.addTemplate('pattern-lockup'));
  const layerGrid=grid(get('layersAccordion').querySelector('.detail-inner'));
  const groupButtons=[
    ['Group','group'],['Ungroup','ungroup'],['Send to other side','side']
  ].map(([label,key])=>button(layerGrid,label,()=>design.batch(key)));
  const guidance=document.createElement('small');
  guidance.id='jcnArtworkGuidance';
  get('elementProperties').append(guidance);
  const measure=document.createElement('canvas').getContext('2d');

  function fill(fields,source,blocked) {
    for (const [name,field] of Object.entries(fields)) {
      field.disabled=blocked;
      if (document.activeElement!==field) field.value=source?.[name]??field.defaultValue;
    }
  }
  function brightness(hex) {
    return [1,3,5].map((index,i)=>{
      const srgb=parseInt(hex.slice(index,index+2),16)/255;
      const linear=srgb<=.04045?srgb/12.92:((srgb+.055)/1.055)**2.4;
      return linear*[.2126,.7152,.0722][i];
    }).reduce((a,b)=>a+b,0);
  }
  function sync() {
    const selection=design.selection();
    const layer=active(),locked=selection.some(item=>item.locked);
    if (layer?.kind==='text') fill(typeFields,layer.style,locked);
    else for (const field of Object.values(typeFields)) field.disabled=false;
    imagePanel.hidden=layer?.kind!=='image';
    fill(imageControls,{...layer?.crop,...layer?.adjust},locked);
    fill(exactControls,layer,locked);
    groupButtons[0].disabled=locked||selection.length<2;
    groupButtons[1].disabled=locked||!selection.some(item=>item.groupId);
    groupButtons[2].disabled=locked||!layer;
    const hints=[];
    if (layer && measure) {
      const box=artwork.footprint(measure,layer,layer.sourcePixels);
      if (box && artwork.crossesPrintArea(box)) hints.push('Part of the selection crosses the print boundary.');
      if (Math.abs(layer.x-50)>3) hints.push('Set Center X to 50% for a centered layout.');
      const color=window.JCNStudio3DBridge?.selection()?.color;
      const backgrounds={white:'#ffffff',black:'#101010'};
      if (/^#[\da-f]{6}$/i.test(layer.color) && backgrounds[color?.toLowerCase()]) {
        const tones=[brightness(layer.color),brightness(backgrounds[color.toLowerCase()])].sort((a,b)=>b-a);
        if ((tones[0]+.05)/(tones[1]+.05)<3) hints.push('Try a stronger contrast with this garment color.');
      }
      if (layer.kind==='image' && box && layer.sourcePixels) {
        const bounds=artwork.imageBounds(layer.sourcePixels,layer);
        if (bounds && (bounds.source.width<box.width*5.12 || bounds.source.height<box.height*5.12)) {
          hints.push('Image may look soft at this preview size. Print DPI requires calibration.');
        }
      }
    }
    guidance.textContent=hints.join(' ');
  }
  window.JCNStudioPro={prepareImage,newTextAppearance:()=>({style:values(typeFields)})};
  for (const event of ['jcn:studio3d-layers','jcn:studio3d-selection','jcn:studio-draft-change']) window.addEventListener(event,sync);
  sync();
})();
