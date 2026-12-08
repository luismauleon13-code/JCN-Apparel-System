// One square design space for the print-zone artboard and its garment texture.
(() => {
  const units = 512;
  const resolution = 1024;
  const imageExtent = 148;
  const strokeWidth = 1.5;
  const maxTextWidth = 460;

  function bounded(value, fallback, min, max) {
    const number = Number(value ?? fallback);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function transform(layer) {
    return {
      x: bounded(layer.x, 50, 0, 100),
      y: bounded(layer.y, 50, 0, 100),
      scale: bounded(layer.scale, 100, 20, 300) / 100,
      rotation: bounded(layer.rotate, 0, -360, 360),
      opacity: bounded(layer.opacity, 100, 0, 100) / 100
    };
  }

  const vectors = ['stripes','dots','ring','diamond'];
  function appearance(layer) {
    const value={};
    if (layer.kind==='shape' && vectors.includes(layer.element)) value.element=layer.element;
    if (typeof layer.groupId==='string' && /^[a-f0-9]{32}$/.test(layer.groupId)) value.groupId=layer.groupId;
    if (layer.kind==='text' && layer.style && typeof layer.style==='object') {
      const s=layer.style;
      value.style={size:bounded(s.size,42,16,100),weight:[400,600,700,900].includes(s.weight)?s.weight:700,
        spacing:bounded(s.spacing,0,-2,14),outline:bounded(s.outline,1.5,0,8),
        outlineColor:/^#[0-9a-f]{6}$/i.test(s.outlineColor)?s.outlineColor:'#ffffff',
        shadow:bounded(s.shadow,0,0,12),align:['left','center','right'].includes(s.align)?s.align:'center',
        curve:bounded(s.curve,0,-65,65)};
    }
    if (layer.kind==='image') {
      if(layer.crop && typeof layer.crop==='object')value.crop=Object.fromEntries(['left','top','right','bottom']
        .map(k=>[k,bounded(layer.crop[k],0,0,40)]));
      if(layer.adjust && typeof layer.adjust==='object')value.adjust={brightness:bounded(layer.adjust.brightness,100,40,180),
        saturation:bounded(layer.adjust.saturation,100,0,200)};
    }
    return value;
  }

  function elementBounds(layer) {
    if(layer.kind!=='shape' || !vectors.includes(layer.element))return null;
    return layer.element==='dots'?{width:110,height:90}:{width:112,height:92};
  }

  function advancedText(context,layer) {
    const style=appearance(layer).style;
    const font=`${style.weight} ${style.size}px ${layer.font || 'Arial'}`;
    context.save();context.font=font;
    const lines=String(layer.text).split('\n').slice(0,4).map(line=>{
      const glyphs=Array.from(line).map(character=>({character,width:context.measureText(character).width}));
      const width=glyphs.reduce((total,item)=>total+item.width,0)+Math.max(0,glyphs.length-1)*style.spacing;
      return {glyphs,width};
    });
    context.restore();
    const widest=Math.max(1,...lines.map(line=>line.width));
    const painter=[];
    const lineHeight=style.size*1.16;
    const angle=lines.length===1?style.curve*Math.PI/180:0;
    const radius=angle ? widest/angle : 0;
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    for(const [i,line] of lines.entries()){
      let offset=style.align==='left'?-widest/2:style.align==='right'?widest/2-line.width:-line.width/2;
      for(const glyph of line.glyphs){
        const center=offset+glyph.width/2;
        const turn=angle?center/radius:0;
        const x=angle?Math.sin(turn)*radius:center;
        const y=(i-(lines.length-1)/2)*lineHeight+(angle?(1-Math.cos(turn))*radius:0);
        // Keep the measured footprint conservative for rotated glyphs and effects.
        const pad=style.outline/2+style.shadow*2+2;
        const hx=glyph.width/2+style.size*.13,hy=style.size*.57;
        const ex=Math.abs(Math.cos(turn))*hx+Math.abs(Math.sin(turn))*hy+pad;
        const ey=Math.abs(Math.sin(turn))*hx+Math.abs(Math.cos(turn))*hy+pad;
        left=Math.min(left,x-ex);right=Math.max(right,x+ex);top=Math.min(top,y-ey);bottom=Math.max(bottom,y+ey);
        painter.push({character:glyph.character,x,y,turn});
        offset+=glyph.width+style.spacing;
      }
    }
    if(!painter.length)return null;
    const scaleX=Math.min(1,maxTextWidth/Math.max(1,right-left));
    return {advanced:true,font,color:layer.color || '#151718',style,glyphs:painter,scaleX,
      width:(right-left)*scaleX,height:bottom-top,x:-(left+right)/2,y:-(top+bottom)/2};
  }

  function textStamp(context, layer) {
    const shape = layer.kind === 'shape';
    const text = String((shape ? layer.symbol : layer.text) ?? '');
    if (!text.trim()) return null;
    if(!shape && layer.style)return advancedText(context,layer);
    const font = shape ? 'bold 105px Arial' : 'bold 42px ' + (layer.font || 'Arial');
    context.save();
    context.font = font;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    const metrics = context.measureText(text);
    context.restore();

    const left = -(metrics.actualBoundingBoxLeft ?? 0);
    const right = metrics.actualBoundingBoxRight ?? metrics.width;
    const top = -(metrics.actualBoundingBoxAscent ?? (shape ? 105 : 42));
    const bottom = metrics.actualBoundingBoxDescent ?? 0;
    const scaleX = Math.min(1, maxTextWidth / Math.max(1, right - left + strokeWidth));
    return {
      text, font, scaleX,
      color: layer.color || '#151718',
      x: -(left + right) / 2,
      y: -(top + bottom) / 2,
      width: Math.max(1, right - left + strokeWidth) * scaleX,
      height: Math.max(1, bottom - top + strokeWidth)
    };
  }

  function drawText(context, stamp) {
    context.save();
    context.scale(stamp.scaleX, 1);
    context.font = stamp.font;
    if(stamp.advanced){
      context.translate(stamp.x,stamp.y);
      context.textAlign='center';context.textBaseline='middle';
      context.fillStyle=stamp.color;context.strokeStyle=stamp.style.outlineColor;
      context.lineWidth=stamp.style.outline;context.lineJoin='round';
      if(stamp.style.shadow){context.shadowColor='rgba(0,0,0,.55)';context.shadowBlur=stamp.style.shadow;
        context.shadowOffsetX=stamp.style.shadow*.35;context.shadowOffsetY=stamp.style.shadow*.55;}
      for(const glyph of stamp.glyphs){
        context.save();context.translate(glyph.x,glyph.y);context.rotate(glyph.turn);
        if(stamp.style.outline)context.strokeText(glyph.character,0,0);
        context.fillText(glyph.character,0,0);context.restore();
      }
      context.restore();return;
    }
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillStyle = stamp.color;
    context.strokeStyle = 'rgba(255,255,255,.8)';
    context.lineWidth = strokeWidth;
    context.strokeText(stamp.text, stamp.x, stamp.y);
    context.fillText(stamp.text, stamp.x, stamp.y);
    context.restore();
  }

  function imageBounds(image,layer={}) {
    if (!image) return null;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if(!width || !height)return null;
    const crop=appearance({...layer,kind:'image'}).crop ?? {left:0,top:0,right:0,bottom:0};
    const source={x:width*crop.left/100,y:height*crop.top/100,
      width:width*(100-crop.left-crop.right)/100,height:height*(100-crop.top-crop.bottom)/100};
    const fit = imageExtent / Math.max(source.width,source.height);
    return { width:source.width*fit,height:source.height*fit,source };
  }

  function layerBounds(context, layer, image) {
    return layer.kind === 'image' ? imageBounds(image,layer) : elementBounds(layer) ?? textStamp(context, layer);
  }

  function footprint(context, layer, image) {
    return footprintFromBounds(layer,layerBounds(context,layer,image));
  }

  function footprintFromBounds(layer,bounds) {
    const pose = transform(layer);
    if (layer.hidden || !pose.opacity) return null;
    if (!bounds) return null;
    const angle = pose.rotation * Math.PI / 180;
    const factor = pose.scale * 100 / units;
    return { ...pose, width: bounds.width * factor, height: bounds.height * factor,
      cos: Math.cos(angle), sin: Math.sin(angle) };
  }

  function crossesPrintArea(box) {
    if (!box) return false;
    const {left,right,top,bottom}=axisBounds(box);
    return left < -1e-8 || right > 100+1e-8 || top < -1e-8 || bottom > 100+1e-8;
  }

  function axisBounds(box) {
    const halfX = (Math.abs(box.cos) * box.width + Math.abs(box.sin) * box.height) / 2;
    const halfY = (Math.abs(box.sin) * box.width + Math.abs(box.cos) * box.height) / 2;
    return {left:box.x-halfX,right:box.x+halfX,top:box.y-halfY,bottom:box.y+halfY};
  }

  function snapPosition(box,x,y,threshold=1.4,area={left:0,right:100,top:0,bottom:100}) {
    const edge=axisBounds(box);
    const snap=(value,min,max,half)=>{
      const targets=[(min+max)/2];
      if(half*2<=max-min)targets.push(min+half,max-half);
      return targets.find(target=>Math.abs(value-target)<=threshold)??value;
    };
    return {x:snap(x,area.left,area.right,box.x-edge.left),
      y:snap(y,area.top,area.bottom,box.y-edge.top)};
  }

  function hitLayers(context, layers, point, tolerance = 0) {
    const hits = [];
    for (let index = layers.length - 1; index >= 0; index--) {
      const { layer, image } = layers[index];
      const box = footprint(context, layer, image);
      if (!box) continue;
      const { x, y, width, height, cos, sin } = box;
      const dx = point.x - x, dy = point.y - y;
      if (Math.abs(dx * cos + dy * sin) <= width / 2 + tolerance &&
          Math.abs(-dx * sin + dy * cos) <= height / 2 + tolerance) hits.push(layer);
    }
    return hits;
  }

  function handleValue(kind, initial, from, to) {
    if (kind === 'scale') return initial * Math.hypot(to.x, to.y) / Math.hypot(from.x, from.y);
    const delta = Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x);
    return ((initial + delta * 180 / Math.PI + 540) % 360) - 180;
  }

  function paintSelection(context, layer, image) {
    const bounds = layerBounds(context, layer, image);
    const { x, y, scale, rotation, opacity } = transform(layer);
    if (!bounds || !opacity || layer.hidden) return;
    const { width, height } = context.canvas;
    const halfWidth = bounds.width * scale / 2 + 7;
    const halfHeight = bounds.height * scale / 2 + 7;
    context.save();
    context.translate(width * x / 100, height * y / 100);
    context.scale(width / units, height / units);
    context.rotate(rotation * Math.PI / 180);
    context.strokeStyle = '#f8ce78';
    context.lineWidth = 3;
    context.setLineDash([8, 5]);
    context.strokeRect(-halfWidth, -halfHeight, halfWidth * 2, halfHeight * 2);
    context.restore();
  }

  function paint(context, layer, image, frame) {
    const stamp = layerBounds(context,layer,image);
    if (!stamp) return;
    const width = frame ? context.canvas.width * 100 / (frame.right - frame.left) : context.canvas.width;
    const height = frame ? context.canvas.height * 100 / (frame.bottom - frame.top) : context.canvas.height;
    const { x, y, scale, rotation, opacity } = transform(layer);
    context.save();
    context.translate(width * (x - (frame?.left ?? 0)) / 100, height * (y - (frame?.top ?? 0)) / 100);
    context.scale(width / units, height / units);
    context.rotate(rotation * Math.PI / 180);
    context.scale(scale, scale);
    context.globalAlpha = opacity;
    if(layer.kind==='image')drawImage(context,layer,image,stamp);
    else if(elementBounds(layer))drawElement(context,layer);
    else drawText(context,stamp);
    context.restore();
  }

  function paintTextSprite(canvas, layer) {
    const context = canvas.getContext('2d');
    const vector=elementBounds(layer);
    const stamp = vector ?? textStamp(context, layer);
    if (!stamp) return 0;
    const density = resolution / units;
    // A small transparent border keeps strokes and antialiasing inside the sprite.
    canvas.width = Math.ceil((stamp.width + 4) * density);
    canvas.height = Math.ceil((stamp.height + 4) * density);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.scale(density, density);
    if(vector)drawElement(context,layer);
    else drawText(context, stamp);
    return canvas.width * 100 / resolution;
  }

  function drawImage(context,layer,image,bounds) {
    const {source,width,height}=bounds;
    const filter=appearance(layer).adjust;
    if(filter)context.filter=`brightness(${filter.brightness}%) saturate(${filter.saturation}%)`;
    if(layer.crop)context.drawImage(image,source.x,source.y,source.width,source.height,-width/2,-height/2,width,height);
    else context.drawImage(image,-width/2,-height/2,width,height);
  }

  function paintImageSprite(canvas,layer,image) {
    const bounds=imageBounds(image,layer);
    if(!bounds)return 0;
    const density=resolution/units;
    canvas.width=Math.ceil(bounds.width*density);canvas.height=Math.ceil(bounds.height*density);
    const context=canvas.getContext('2d');
    context.translate(canvas.width/2,canvas.height/2);context.scale(density,density);
    drawImage(context,layer,image,bounds);
    return bounds.width*100/units;
  }

  function drawElement(context,layer) {
    context.fillStyle=layer.color || '#151718';
    context.strokeStyle=context.fillStyle;
    if(layer.element==='stripes'){
      for(const y of [-46,-28,-10,8,26,37])context.fillRect(-56,y,112,9);
    }else if(layer.element==='dots'){
      for(let y=-38;y<=38;y+=19)for(let x=-48;x<=48;x+=24){
        context.beginPath();context.arc(x,y,7,0,Math.PI*2);context.fill();
      }
    }else if(layer.element==='ring'){
      context.beginPath();context.ellipse(0,0,51,41,0,0,Math.PI*2);context.lineWidth=10;context.stroke();
    }else{
      context.beginPath();context.moveTo(0,-46);context.lineTo(56,0);context.lineTo(0,46);context.lineTo(-56,0);context.closePath();context.fill();
    }
  }

  const artwork = Object.freeze({ resolution, imageWidth: imageExtent * 100 / units, transform, paint, paintTextSprite,
    appearance,elementBounds,footprintFromBounds,axisBounds,snapPosition,imageBounds,paintImageSprite,
    footprint, crossesPrintArea, hitLayers, handleValue, paintSelection });
  if (typeof module === 'object' && module.exports) module.exports = artwork;
  else window.JCNStudioArtwork = artwork;
})();
