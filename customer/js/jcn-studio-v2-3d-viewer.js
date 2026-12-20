// JCN Realistic 3D Apparel Viewer — Phase 2 Step 2
// The approved Phase 1.3 UI and Supabase product catalog stay in charge of state.
// T-Shirt model: JCN verified static GLB. Other categories require their own model.
// Studio uses a verified front/back torso UV chart. Legacy pages retain their reference preview.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const COTTON_PILOT_MODEL = 'jcn-classic-regular-tee-v1';
const COTTON_FINISHES = {
  'cotton-jersey': { threads: 192, gain: 2.9, grain: .032, normal: 1.18, roughness: .92, ribs: 84, ink: .056 },
  'heavy-cotton': { threads: 144, gain: 2.2, grain: .043, normal: 1.28, roughness: .95, ribs: 68, ink: .06 }
};
const $ = id => document.getElementById(id);
const stage = $('designStage');
const host = $('jcnGLBViewer');
const status = $('jcnModelStatus');
const fallback = $('jcnModelFallback');
const fallbackImage = $('jcnModelFallbackImage');
const defaultFallbackImage = fallbackImage?.getAttribute('src');
const fallbackTitle = $('jcnModelFallbackTitle');
const fallbackDetail = $('jcnModelFallbackDetail');
const realButton = $('jcnViewReal3D');
const placeButton = $('jcnEditPlacement');
const fullAvatarButton = $('jcnViewFullAvatar');
const bridge = window.JCNStudio3DBridge;

if (!stage || !host || !bridge) {
  console.warn('JCN Studio 3D: missing view container or product state bridge.');
} else {
  initializeViewer();
}

function initializeViewer() {
  const surfaceArtwork=stage.hasAttribute('data-surface-artwork');
  const studioBackdrop = surfaceArtwork && document.body.classList.contains('jcn-premium-studio');
  if(surfaceArtwork)fallbackImage.addEventListener('error',()=>{
    fallbackImage.hidden=true;
    fallbackDetail.textContent='Catalog photo unavailable.';
  });
  const studioAvatarPath='../assets/models/avatar/jcn-avatar.glb';
  const MODEL_PATHS = {
    'T-Shirt': [studioAvatarPath, '../assets/models/phase2/jcn-reference-avatar.glb'],
    'Hoodie': ['../assets/models/studio/jcn-hoodie-look.glb'],
    'Polo Shirt': ['../assets/models/studio/jcn-polo-look.glb'],
    'Sweatshirt': ['../assets/models/studio/jcn-sweatshirt-look.glb']
  };
  const COLOR_HEX = {
    'black':'#161616', 'white':'#f4f4ee', 'navy blue':'#24374c',
    'blue':'#2770a9', 'red':'#a92430', 'maroon':'#6d2638',
    'gray':'#888888','grey':'#888888','cream':'#e9e1cf','mustard':'#d4ac3b',
    'army green':'#516340','dark green':'#264d38','deep royal':'#264ead',
    'pink':'#e3a9b4','brown':'#8d5b38','rust':'#b65e3c',
    'mint':'#91c8b7','taupe':'#a98d76'
  };
  const tint = new THREE.Color();
  const tintAmount = {value:0};
  let mappedShirtColor=false;
  const scene = new THREE.Scene();
  if (!studioBackdrop) scene.background = new THREE.Color('#dadbd3');
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 140);
  camera.position.set(0, .8, 6.8);
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({antialias:true, alpha:studioBackdrop, powerPreference:'high-performance'});
  } catch (error) {
    console.warn('JCN Studio 3D could not initialize WebGL.', error.message);
    if (fallback) fallback.hidden = false;
    if (fallbackTitle) fallbackTitle.textContent = '3D preview unavailable';
    if (fallbackDetail) fallbackDetail.textContent = 'Continue editing your artwork in 2D.';
    if (status) status.textContent = '3D preview unavailable';
    window.JCNStudio3D = {
      surfaceState: () => 'unavailable', framing: () => 'shirt', setMode() {},
      directArtworkAvailable: () => false, supportsSurfaceArtwork: () => false, supportsStandaloneGarment: () => false
    };
    window.dispatchEvent(new CustomEvent('jcn:studio3d-surface',{detail:{supported:false,state:'unavailable'}}));
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  renderer.domElement.setAttribute('aria-label', 'Rotatable realistic JCN 3D apparel avatar');
  host.append(renderer.domElement);
  const light1 = new THREE.HemisphereLight(0xffffff, 0x777b85, 2.3);
  scene.add(light1);
  const light2 = new THREE.DirectionalLight(0xffffff, 3.2);
  light2.position.set(4,6,5);
  scene.add(light2);
  const fill = new THREE.DirectionalLight(0xffffff, 1.4);
  fill.position.set(-3,3,-5);
  scene.add(fill);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.enablePan = false;
  orbit.minDistance = 1.4;
  orbit.maxDistance = 16;
  orbit.target.set(0, .55, 0);
  orbit.maxPolarAngle = Math.PI * .95;
  orbit.update();
  const loader = new GLTFLoader();
  let garmentRoot = null;
  let rawScene = null;
  let shirtPreview = null;
  let authoredGarment = false;
  let cottonPilot = false;
  let mattePrint = false;
  let garmentTrim = [];
  let avatarMeshes = [];
  let currentCategory = null;
  let currentModelKey = null;
  let modelState = 'empty';
  let mode = '3d';
  let framing = surfaceArtwork && stage.dataset.jcnShirtView === 'garment' ? 'shirt' : 'full';
  let fitDistance = 0;
  let visibleHalfSize;
  let autoRotate = false;
  let loadId = 0;
  let loadingModelKey = null;
  let artworkSupported = false;
  let artworkState = 'idle';
  let renderFrame = 0;
  let bodySizeFactor = 1;
  let paintDebounce = 0;
  let paintRevision = 0;
  const failedPaths = new Set();
  const renderTextures = {front:null,back:null};
  const imageCache = new Map();
  const viewport=renderer.domElement;
  const printSurfaces=new Map();
  const raycaster=new THREE.Raycaster();
  const rayPoint=new THREE.Vector2();
  // Keep the camera outside the bounding sphere even when orbiting a sleeve
  // or a print near the edge. Magnification changes the lens, never the mesh.
  const frameCenter=new THREE.Vector3();
  const minZoom=.5, maxZoom=16;
  const focusButton=$('jcnFocusSelection');
  const panButton=$('movePreview');
  const spinButton=$('rotatePreview');
  let panMode=false;

  const handles=$('jcnTransformHandles');
  const gripButtons=handles ? [...handles.querySelectorAll('[data-artwork-handle]')] : [];
  const handleToggle=$('jcnHandleVisibility');
  const printToggle=$('jcnPrintZoneToggle');
  const printNote=$('jcnPrintZoneNote');
  let paintedLayers={front:[],back:[]};
  let artworkGesture=null;
  let emptyPointer=null;
  let handleFrame=null;
  let lastPick=null;
  let contextLost=false;
  const product = () => bridge.selection();
  const setStatus = message => {status.textContent=message;};
  const angles = {front:0, right:Math.PI/2, back:Math.PI, left:-Math.PI/2};

  function disposeMeshes(root, extraTextures=[]) {
    const geometries=new Set();
    const materials=new Set();
    const textures=new Set(extraTextures);
    root?.traverse(object=>{
      if(!object.isMesh)return;
      geometries.add(object.geometry);
      for(const material of [object.material].flat())materials.add(material);
    });
    for(const material of materials){
      for(const key of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap','aoMap']){
        if(material[key])textures.add(material[key]);
      }
      material.dispose();
    }
    for(const geometry of geometries)geometry.dispose();
    const bitmaps=new Set();
    for(const texture of textures){
      texture.dispose();
      // GLTFLoader decodes scene-owned images when Three.js's global cache is off.
      if(!THREE.Cache.enabled && typeof ImageBitmap!=='undefined' && texture.image instanceof ImageBitmap){
        bitmaps.add(texture.image);
      }
    }
    for(const bitmap of bitmaps)bitmap.close();
  }

  function setArtworkSupport(state) {
    if(artworkState===state)return;
    artworkState=state;
    artworkSupported=state==='ready';
    syncEditingAccess();
    window.dispatchEvent(new CustomEvent('jcn:studio3d-surface',{detail:{supported:artworkSupported,state}}));
  }

  function disposeCurrent() {
    finishArtworkGesture(false);
    if(garmentRoot)scene.remove(garmentRoot);
    disposeMeshes(garmentRoot || rawScene,Object.values(renderTextures).filter(Boolean).map(item=>item.texture));
    garmentRoot=null;
    rawScene=null;
    shirtPreview=null;
    authoredGarment=false;
    cottonPilot=false;
    mattePrint=false;
    garmentTrim=[];
    currentModelKey=null;
    avatarMeshes=[];
    printSurfaces.clear();
    paintedLayers={front:[],back:[]};
    lastPick=null;
    paintRevision++;
    fitDistance=0;
    visibleHalfSize=undefined;
    renderTextures.front=null;
    renderTextures.back=null;
    setArtworkSupport('idle');
  }

  function syncSize() {
    if (!garmentRoot) return;
    const sizes=['XS','S','M','L','XL','2XL','3XL'];
    const index=sizes.indexOf(product()?.size || 'M');
    bodySizeFactor = index<0?1:1+(index-2)*.015;
    // Illustrative scaling ONLY, not true graded pattern geometry.
    garmentRoot.scale.set(bodySizeFactor, 1, bodySizeFactor);
  }

  function setShirtTint(color) {
    const normalized = String(color || '').trim().toLowerCase();
    const model=surfaceArtwork ? product()?.model : null;
    const palette=model?.colorways?.[normalized];
    const hex=model?.colorways ? palette?.body
      : COLOR_HEX[normalized] || (/^#[0-9a-f]{6}$/i.test(normalized)?normalized:null);
    mappedShirtColor=Boolean(hex);
    tint.set(hex || '#e8e7e1');
    for(const [material,original] of garmentTrim){
      const accent=palette?.trim?.[material.name];
      if(accent)material.color.set(accent);
      else material.color.copy(original);
    }
    // The bundled shirt's color atlas contains a reference decal. The standalone
    // Studio uses the fabric tint with the mesh's original normal detail instead.
    tintAmount.value=surfaceArtwork ? 1 : hex ? .96 : 0;
    if(surfaceArtwork){
      if(hex && (model?.garmentNode || product()?.category==='T-Shirt'))stage.style.setProperty('--jcn-shirt-preview-color',hex);
      else stage.style.removeProperty('--jcn-shirt-preview-color');
    }
  }

  function createArtworkTexture(side, flipY=true) {
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=surfaceArtwork ? bridge.artwork?.resolution ?? 512 : 512;
    const texture=new THREE.CanvasTexture(canvas);
    texture.colorSpace=THREE.SRGBColorSpace;
    texture.flipY=flipY;
    if(mattePrint)sampleFabricTexture(texture);
    renderTextures[side]={canvas,texture};
  }

  function sampleFabricTexture(texture) {
    if(!texture)return;
    const anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
    if(anisotropy>texture.anisotropy){
      texture.anisotropy=anisotropy;
      texture.needsUpdate=true;
    }
  }

  function extractShirtGeometry(source) {
    const position=source.getAttribute('position');
    const index=source.getIndex();
    if(!index || !position || index.count%3)return null;

    // Weld for component discovery across atlas seams. Keep the original seam
    // vertices, UVs and normals in the extracted cloth geometry.
    const welded=new Map();
    const representatives=new Uint32Array(position.count);
    const parents=[];
    let highest=0;
    for(let i=0;i<position.count;i++){
      const key=[position.getX(i),position.getY(i),position.getZ(i)]
        .map(value=>Math.round(value*1e5)).join(',');
      if(!welded.has(key)){
        welded.set(key,parents.length);
        parents.push(parents.length);
      }
      representatives[i]=welded.get(key);
      if(position.getY(i)>position.getY(highest))highest=i;
    }
    function root(vertex){
      while(parents[vertex]!==vertex){
        parents[vertex]=parents[parents[vertex]];
        vertex=parents[vertex];
      }
      return vertex;
    }
    for(let i=0;i<index.count;i+=3){
      const first=representatives[index.getX(i)];
      for(let j=1;j<3;j++)parents[root(representatives[index.getX(i+j)])]=root(first);
    }
    if(new Set(representatives.map(root)).size!==2)return null;

    const shirtRoot=root(representatives[highest]);
    const remap=new Map(), sourceVertices=[], shirtIndices=[];
    for(let i=0;i<index.count;i++){
      const vertex=index.getX(i);
      if(root(representatives[vertex])!==shirtRoot)continue;
      if(!remap.has(vertex)){
        remap.set(vertex,sourceVertices.length);
        sourceVertices.push(vertex);
      }
      shirtIndices.push(remap.get(vertex));
    }
    const uv=source.getAttribute('uv');
    // The verified bundled GLB has disjoint shirt and trousers atlas islands.
    if(!uv || !shirtIndices.length || shirtIndices.length===index.count ||
        sourceVertices.some(vertex=>uv.getY(vertex)>.42))return null;

    const fabric=new Float32Array(position.count);
    for(const vertex of sourceVertices)fabric[vertex]=1;
    source.setAttribute('jcnShirtFabric',new THREE.BufferAttribute(fabric,1));

    const shirt=new THREE.BufferGeometry();
    shirt.setIndex(shirtIndices);
    for(const [name,attribute] of Object.entries(source.attributes)){
      const values=new Float32Array(sourceVertices.length*attribute.itemSize);
      sourceVertices.forEach((vertex,i)=>{
        for(let axis=0;axis<attribute.itemSize;axis++){
          values[i*attribute.itemSize+axis]=attribute.getComponent(vertex,axis);
        }
      });
      shirt.setAttribute(name,new THREE.BufferAttribute(values,attribute.itemSize));
    }
    shirt.computeBoundingBox();
    return shirt;
  }

  function prepareSurfaceArtwork(outfit) {
    const geometry=outfit.geometry;
    const positions=geometry.getAttribute("position");
    const coordinates=new Float32Array(positions.count*2);
    // The bundled outfit has a shared shirt/jeans atlas. A second chart covers
    // the verified 0.28-unit torso square without altering its base texture UVs.
    for(let i=0;i<positions.count;i++){
      coordinates[i*2]=positions.getX(i)/.28+.5;
      coordinates[i*2+1]=(positions.getY(i)-1.18)/.28+.5;
    }
    geometry.setAttribute("jcnArtworkUV",new THREE.BufferAttribute(coordinates,2));
    createArtworkTexture("front");
    createArtworkTexture("back");
  }

  function applySurfaceArtwork(shader) {
    shader.uniforms.jcnFrontArtwork={value:renderTextures.front.texture};
    shader.uniforms.jcnBackArtwork={value:renderTextures.back.texture};
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 jcnArtworkUV;\nvarying vec2 vJcnArtworkUV;\nvarying float vJcnArtworkFacing;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvJcnArtworkUV=jcnArtworkUV;\nvJcnArtworkFacing=normal.z;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D jcnFrontArtwork;\nuniform sampler2D jcnBackArtwork;\nvarying vec2 vJcnArtworkUV;\nvarying float vJcnArtworkFacing;')
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
      if (gl_FrontFacing && abs(vJcnArtworkFacing) > 0.2 &&
          all(greaterThanEqual(vJcnArtworkUV, vec2(0.0))) && all(lessThanEqual(vJcnArtworkUV, vec2(1.0)))) {
        vec4 artwork = vJcnArtworkFacing > 0.0
          ? texture2D(jcnFrontArtwork, vJcnArtworkUV)
          : texture2D(jcnBackArtwork, vec2(1.0 - vJcnArtworkUV.x, vJcnArtworkUV.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, artwork.rgb, artwork.a);
      }`);
  }

  function applyCottonFabric(shader, finish) {
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
      #ifdef USE_MAP
        const vec3 jcnLumaWeights = vec3(0.2126, 0.7152, 0.0722);
        float jcnClothLuma = dot(sampledDiffuseColor.rgb, jcnLumaWeights);
        vec2 yarnPhase = vMapUv * vec2(${finish.threads}.0, ${finish.threads * 2}.0);
        vec2 yarnFilter = 1.0 - smoothstep(vec2(0.18), vec2(0.55), fwidth(yarnPhase));
        vec2 yarn = cos(yarnPhase * 6.2831853) * yarnFilter;
        float jcnThreadTone = ${finish.grain} * (yarn.x * yarn.y + 0.25 * yarn.y);
        // Both tintable cotton atlases are centered near the same gray luminance.
        float clothVariation = clamp((jcnClothLuma - 0.672) * ${finish.gain}, -0.09, 0.09);
        diffuseColor.rgb *= 1.0 + clothVariation + jcnThreadTone;
      #endif`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      #ifdef USE_MAP
        roughnessFactor = clamp(roughnessFactor - 0.65 * jcnThreadTone, 0.0, 1.0);
      #endif`);
  }

  function applyCottonRib(shader, finish) {
    applyCottonFabric(shader, finish);
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 jcnRibUV;\nvarying vec2 vJcnRibUV;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvJcnRibUV=jcnRibUV;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vJcnRibUV;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        // Circumferential coordinates follow the neckband across the UV seam.
        float ribPhase = vJcnRibUV.x * (${finish.ribs}.0 * 6.2831853);
        float ribDetail = 1.0 - smoothstep(0.65, 2.8, fwidth(ribPhase));
        float ribGroove = cos(ribPhase) * ribDetail;
        float ribEdge = smoothstep(0.03, 0.23, min(vJcnRibUV.y, 1.0 - vJcnRibUV.y));
        diffuseColor.rgb *= 0.929 + 0.044 * ribEdge + 0.108 * ribGroove * ribEdge;
      `)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor - 0.023 * ribGroove * ribEdge, 0.0, 1.0);`);
  }

  function applyAuthoredArtwork(shader, texture, matteInk, finish) {
    shader.uniforms.jcnArtwork={value:texture};
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 jcnArtworkUV;\nvarying vec2 vJcnArtworkUV;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvJcnArtworkUV=jcnArtworkUV;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D jcnArtwork;\nvarying vec2 vJcnArtworkUV;');
    if(!matteInk){
      shader.fragmentShader=shader.fragmentShader.replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
        if (gl_FrontFacing) {
          vec4 artwork=texture2D(jcnArtwork,vJcnArtworkUV);
          diffuseColor.rgb=mix(diffuseColor.rgb,artwork.rgb,artwork.a);
        }`);
      return;
    }

    if(finish)applyCottonFabric(shader, finish);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
        float jcnInkCoverage = 0.0;
        #ifdef USE_MAP
          // Sample the coarser mip before the alpha branch so its UV derivatives stay defined.
          const vec3 inkLumaWeights = vec3(0.2126, 0.7152, 0.0722);
          float clothLuma = dot(sampledDiffuseColor.rgb, inkLumaWeights);
          float clothAverage = dot(texture2D(map, vMapUv, 1.75).rgb, inkLumaWeights);
          float weave = clamp((clothLuma - clothAverage) * 4.0, -0.055, 0.055);
        #endif
        if (gl_FrontFacing) {
          vec4 artwork = texture2D(jcnArtwork, vJcnArtworkUV);
          jcnInkCoverage = artwork.a;
          vec3 ink = artwork.rgb;
          #ifdef USE_MAP
            ink *= 0.985 + weave ${finish ? '+ 0.75 * jcnThreadTone' : ''};
          #endif
          // A small substrate contribution softens dense ink while retaining the original coverage.
          ink = mix(ink, diffuseColor.rgb, ${finish?.ink ?? .045});
          diffuseColor.rgb = mix(diffuseColor.rgb, ink, jcnInkCoverage);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, ${finish ? .87 : .82}, jcnInkCoverage);`);
  }

  function prepareAuthoredGarment(sceneRoot, model) {
    const garment=sceneRoot.getObjectByName(model.garmentNode);
    if(!garment)return false;
    const garmentMeshes=new Set();
    const fabricMeshes=new Set();
    const printMeshes=new Map();
    garment.traverse(mesh=>{
      if(!mesh.isMesh)return;
      garmentMeshes.add(mesh);
      if(Array.isArray(mesh.material))return;
      const name=mesh.material.name;
      if(!name.startsWith('Fabric_'))return;
      fabricMeshes.add(mesh);
      for(const [side,material] of Object.entries(model.printMaterials)){
        if(name===material)printMeshes.set(side,mesh);
      }
    });
    for(const side of ['front','back']){
      const geometry=printMeshes.get(side)?.geometry;
      if(!geometry?.getIndex() || !['position','normal','uv','uv1'].every(key=>geometry.hasAttribute(key)))return false;
    }

    const finish=COTTON_FINISHES[model.fabricFinish];
    const matteInk=Boolean(finish) || model.printFinish==='matte';
    cottonPilot=model.id===COTTON_PILOT_MODEL;
    mattePrint=matteInk;
    const ribMaterials=new Set();
    if(finish && model.ribKnitUV){
      for(const mesh of fabricMeshes){
        const uv=mesh.geometry.getAttribute('uv1');
        if(mesh.material.name!=='Fabric_Rib' || !uv)continue;
        mesh.geometry.setAttribute('jcnRibUV',uv);
        ribMaterials.add(mesh.material);
      }
    }
    for(const material of new Set([...fabricMeshes].map(mesh=>mesh.material))){
      material.color=tint;
      if(finish){
        const edge=material.name==='Fabric_Rib' || material.name==='Fabric_Interior';
        material.roughness=finish.roughness + (edge ? .03 : 0);
        material.normalScale.multiplyScalar(finish.normal);
        sampleFabricTexture(material.map);
        const rib=ribMaterials.has(material);
        material.customProgramCacheKey=()=> model.fabricFinish+(rib?'_rib':'_cloth');
        material.onBeforeCompile=shader=>rib?applyCottonRib(shader,finish):applyCottonFabric(shader,finish);
      } else {
        material.roughness=Math.min(.88, material.roughness+.04);
        material.normalScale.multiplyScalar(1.4);
      }
    }
    garmentTrim=[...new Set([...garmentMeshes].flatMap(mesh=>[mesh.material].flat()))]
      .filter(material=>material.name.startsWith('Trim_') && material.color)
      .map(material=>[material,material.color.clone()]);
    setShirtTint(product()?.color);
    for(const [side,mesh] of printMeshes){
      createArtworkTexture(side,false);
      printSurfaces.set(mesh,side);
      mesh.geometry.setAttribute('jcnArtworkUV',mesh.geometry.getAttribute('uv1'));
      const material=mesh.material;
      if(matteInk)sampleFabricTexture(material.map);
      material.customProgramCacheKey=()=> finish?model.fabricFinish+'_ink':
        matteInk?'JCN_Authored_Matte_Ink':'JCN_Authored_Garment_Artwork';
      const {texture}=renderTextures[side];
      material.onBeforeCompile=shader=>applyAuthoredArtwork(shader,texture,matteInk,finish);
    }
    sceneRoot.traverse(mesh=>{
      if(mesh.isMesh && !garmentMeshes.has(mesh))avatarMeshes.push([mesh,mesh.visible]);
    });
    shirtPreview=garment;
    authoredGarment=true;
    return true;
  }

  function prepareClothingMaterials(sceneRoot, enableSurface) {
    let supported=false;
    let outfit=null;
    sceneRoot.traverse(object=>{
      if(!object.isMesh)return;
      const name=(String(object.name||'')+' '+String(object.material?.name||'')).toLowerCase();
      if(!/casualsuit|shirt|clothing|garment/.test(name))return;
      const geometry=object.geometry;
      const hasChart=enableSurface && !supported && name.includes('jcn_static_male_casualsuit06') &&
        ['position','normal','uv'].every(attribute=>geometry.hasAttribute(attribute));
      let standaloneGeometry=null;
      if(hasChart){
        prepareSurfaceArtwork(object);
        standaloneGeometry=extractShirtGeometry(geometry);
        supported=true;
      }
      // The original model has one outfit mesh containing both the shirt and jeans.
      for(const material of [object.material].flat()){
        const prior=material.onBeforeCompile;
        material.onBeforeCompile=shader=>{
          prior?.call(material,shader,renderer);
          shader.uniforms.jcnShirtTint={value:tint};
          shader.uniforms.jcnTintAmount=tintAmount;
          const fabricAttribute=standaloneGeometry?'attribute float jcnShirtFabric;\n':'';
          const shirtMask=standaloneGeometry?'jcnShirtFabric':'smoothstep(0.82,0.94,position.y)';
          shader.vertexShader=shader.vertexShader
            .replace('#include <common>','#include <common>\n'+fabricAttribute+'varying float vJcnShirtFabric;')
            .replace('#include <begin_vertex>','#include <begin_vertex>\nvJcnShirtFabric='+shirtMask+';');
          shader.fragmentShader=shader.fragmentShader
            .replace('#include <common>','#include <common>\nvarying float vJcnShirtFabric;\nuniform vec3 jcnShirtTint;\nuniform float jcnTintAmount;')
            .replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor.rgb=mix(diffuseColor.rgb,jcnShirtTint,vJcnShirtFabric*jcnTintAmount);');
          if(hasChart)applySurfaceArtwork(shader);
        };
        material.customProgramCacheKey=()=>standaloneGeometry?'JCN_Isolated_Shirt_Artwork'
          : hasChart?'JCN_Torso_Artwork':'JCN_Shirt_Tint_Phase2_Step2';
        material.needsUpdate=true;
      }
      if(standaloneGeometry){
        outfit=object;
        shirtPreview=object.clone(false);
        shirtPreview.name='JCN_Standalone_Shirt';
        shirtPreview.geometry=standaloneGeometry;
        // The collar and sleeve openings expose the cloth's reverse face. Keep
        // that face visible without printing on it or changing the Avatar material.
        const showInterior=material=>{
          const clone=material.clone();
          clone.side=THREE.DoubleSide;
          clone.onBeforeCompile=material.onBeforeCompile;
          clone.customProgramCacheKey=material.customProgramCacheKey;
          return clone;
        };
        shirtPreview.material=Array.isArray(object.material)
          ? object.material.map(showInterior) : showInterior(object.material);
        shirtPreview.visible=false;
      }
    });
    if(outfit){
      sceneRoot.traverse(object=>{if(object.isMesh)avatarMeshes.push([object,object.visible]);});
      outfit.parent.add(shirtPreview);
    }
    return supported;
  }

  function createLegacyPrintPlane(side) {
    createArtworkTexture(side);
    const surface=renderTextures[side];
    const material=new THREE.MeshBasicMaterial({
      map:surface.texture,transparent:true,opacity:1,depthTest:true,depthWrite:false,
      side:THREE.FrontSide,polygonOffset:true,polygonOffsetFactor:-2
    });
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(.28,.30),material);
    mesh.position.set(0,1.18,side==='front'?.195:-.139);
    if(side==='back')mesh.rotation.y=Math.PI;
    mesh.renderOrder=15;
    mesh.visible=false;
    rawScene.add(mesh);
    surface.mesh=mesh;
  }

  async function getImage(url) {
    if (!url) return null;
    if (imageCache.has(url)) return imageCache.get(url);
    const load = new Promise(resolve=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>resolve(null);
      img.src=url;
    });
    imageCache.set(url,load);
    if(imageCache.size>32)imageCache.delete(imageCache.keys().next().value);
    return load;
  }

  async function paintPrints(revision) {
    if(!garmentRoot || !renderTextures.front || !renderTextures.back)return;
    const lists=bridge.layers();
    const sides=['front','back'];
    const artwork=await Promise.all(sides.map(side=>Promise.all((lists[side]||[])
      .filter(layer=>!layer.hidden)
      .map(async layer=>({
        layer:{...layer},
        image:layer.kind==='image' ? await getImage(bridge.imageUrl(layer.id)) : null
      })))));
    if(revision!==paintRevision)return;
    const editing=isDesignPreview();
    const selection=isSurfaceEditing() ? window.JCNStudioDesign?.selected() : null;
    const selectedIds=new Set(selection ? window.JCNStudioDesign.selection().map(layer=>layer.id) : []);

    sides.forEach((side,index)=>{
      const {canvas,texture,mesh}=renderTextures[side];
      const ctx=canvas.getContext('2d');
      ctx.clearRect(0,0,canvas.width,canvas.height);
      for(const {layer,image} of artwork[index]){
        if(surfaceArtwork && bridge.artwork?.paint){
          bridge.artwork.paint(ctx,layer,image);
          continue;
        }
        ctx.save();
        ctx.translate(layer.x/100*canvas.width,layer.y/100*canvas.height);
        ctx.rotate((Number(layer.rotate)||0)*Math.PI/180);
        ctx.globalAlpha=THREE.MathUtils.clamp(Number(layer.opacity ?? 100)/100,0,1);
        const scale=THREE.MathUtils.clamp(Number(layer.scale ?? 100)/100,.2,3);
        ctx.scale(scale,scale);
        if(layer.kind==='image'){
          if(image){
            const ratio=148/Math.max(image.width,image.height);
            ctx.drawImage(image,-image.width*ratio/2,-image.height*ratio/2,image.width*ratio,image.height*ratio);
          }
        } else {
          ctx.textAlign='center';ctx.textBaseline='middle';
          ctx.fillStyle=layer.color||'#151718';
          ctx.strokeStyle='rgba(255,255,255,.8)';ctx.lineWidth=1.5;
          ctx.font=layer.kind==='shape'?'bold 105px Arial':'bold 42px '+(layer.font||'Arial');
          const content=String(layer.kind==='shape'?layer.symbol:layer.text||'');
          ctx.strokeText(content,0,0,460);
          ctx.fillText(content,0,0,460);
        }
        ctx.restore();
      }
      const guide=editing ? window.JCNStudioDTFEditor?.guide(side) : null;
      const safe=editing ? window.JCNStudioDTFEditor?.safeGuide(side) : null;
      const showGuide=editing && printToggle?.getAttribute('aria-pressed')==='true';
      if(editing){
        const clipped=artwork[index].some(({layer,image})=>{
          const box=bridge.artwork.footprint(ctx,layer,image);
          if(!box)return false;
          return guide||safe ? !window.JCNStudioDTF.fits(bridge.artwork.axisBounds(box),guide??safe) : bridge.artwork.crossesPrintArea(box);
        });
        if(showGuide){
          if(safe){
            ctx.save();
            ctx.lineWidth=5;
            ctx.strokeStyle=clipped?'#aa5e42':'#527350';
            ctx.setLineDash([16,12]);
            ctx.strokeRect(...guidePixels(ctx,safe));
            ctx.restore();
          }
          if(guide || !safe)drawPrintGuide(ctx,clipped,guide);
        }
        if(side===window.JCNStudioDesign?.side() && $('jcnAlignmentGuides')?.checked)drawCenterGuides(ctx,guide??safe);
      }
      if(selection?.side===side){
        for(const {layer,image} of artwork[index]){
          if(selectedIds.has(layer.id))bridge.artwork.paintSelection(ctx,layer,image);
        }
      }
      paintedLayers[side]=artwork[index];
      if(mesh)mesh.visible=Boolean((guide||safe) && showGuide) || artwork[index].some(({layer,image})=>layer.kind!=='image' || image);
      texture.needsUpdate=true;
    });
    requestRender();
  }

  function guidePixels(ctx,guide,inset=0) {
    const {width,height}=ctx.canvas;
    if(!guide)return [inset,inset,width-inset*2,height-inset*2];
    return [guide.left*width/100,guide.top*height/100,
      (guide.right-guide.left)*width/100,(guide.bottom-guide.top)*height/100];
  }

  function drawPrintGuide(ctx,clipped,guide) {
    const rect=guidePixels(ctx,guide,6);
    ctx.save();
    ctx.setLineDash(guide?.verified?[]:guide?[19,12]:[13,9]);
    ctx.lineWidth=guide?14:6;
    ctx.strokeStyle=guide?(clipped?'#702f1f':'#382516'):'#292019';
    ctx.strokeRect(...rect);
    ctx.lineWidth=guide?6:3;
    ctx.strokeStyle=clipped?'#ffad66':guide?'#efbc67':'#f5d99a';
    ctx.strokeRect(...rect);
    ctx.restore();
  }

  function drawCenterGuides(ctx,guide) {
    const [left,top,width,height]=guidePixels(ctx,guide);
    ctx.save();
    ctx.strokeStyle='#ae7a30';
    ctx.lineWidth=2;
    ctx.setLineDash([12,8]);
    ctx.beginPath();
    ctx.moveTo(left+width/2,top);
    ctx.lineTo(left+width/2,top+height);
    ctx.moveTo(left,top+height/2);
    ctx.lineTo(left+width,top+height/2);
    ctx.stroke();
    ctx.restore();
  }

  function schedulePaint() {
    const revision=++paintRevision;
    clearTimeout(paintDebounce);
    paintDebounce=setTimeout(()=>paintPrints(revision).catch(err=>console.warn('3D print preview:',err)),surfaceArtwork?0:85);
  }

  function fitLoadedAvatar(modelScene) {
    const bbox=new THREE.Box3().setFromObject(modelScene);
    const size=bbox.getSize(new THREE.Vector3());
    const center=bbox.getCenter(new THREE.Vector3());
    const span=Math.max(size.x,size.y,size.z);
    if (!Number.isFinite(span) || span<.0001) throw new Error('GLB has no readable geometry.');
    const fitted=new THREE.Group();
    modelScene.position.sub(center);
    modelScene.scale.setScalar(3.5/span);
    fitted.add(modelScene);
    fitted.position.y=.6;
    return fitted;
  }

  const isShirtFrame=()=>framing==='shirt' && (authoredGarment || currentCategory==='T-Shirt');
  const presentsGarment=()=>isShirtFrame() && Boolean(shirtPreview);

  function directArtworkAvailable() {
    return surfaceArtwork && artworkSupported && !contextLost && printSurfaces.size===2;
  }

  function isDesignPreview() {
    return directArtworkAvailable() && bridge.step()==='design' && stage.dataset.editorView!=='editor';
  }

  function isSurfaceEditing() {
    return false;
  }

  function syncEditingAccess() {
    const editing=isSurfaceEditing();
    viewport.tabIndex=editing?0:-1;
    if(isDesignPreview())viewport.setAttribute('aria-describedby','jcnSurfaceEditingHint');
    else viewport.removeAttribute('aria-describedby');
    if(printToggle)printToggle.hidden=!isDesignPreview();
    if(handleToggle)handleToggle.hidden=!editing;
    if(printNote)printNote.hidden=!isDesignPreview() || printToggle?.getAttribute('aria-pressed')!=='true';
    if(!editing){
      if(handles)handles.hidden=true;
      handleFrame=null;
    }
  }

  function visibleIntersection({object}) {
    for(let node=object; node; node=node.parent)if(!node.visible)return false;
    return true;
  }

  function surfaceHit(x,y) {
    camera.updateMatrixWorld();
    rayPoint.set(x,y);
    raycaster.setFromCamera(rayPoint,camera);
    return raycaster.intersectObject(presentsGarment()?shirtPreview:garmentRoot,true).find(visibleIntersection);
  }

  function printPoint(event) {
    const bounds=viewport.getBoundingClientRect();
    if(!bounds.width || !bounds.height || !garmentRoot)return null;
    const x=(event.clientX-bounds.left)/bounds.width;
    const y=(event.clientY-bounds.top)/bounds.height;
    if(x<0 || x>1 || y<0 || y>1)return null;
    const nx=x*2-1,ny=1-y*2;
    const hit=surfaceHit(nx,ny);
    let side=printSurfaces.get(hit?.object);
    let uv=hit?.uv1;
    if(hit && !side){
      // At a shared triangle edge the center ray can miss the fabric and hit
      // the lining. Only bridge a subpixel gap on the same visible UV chart.
      const dx=.1/bounds.width; // 0.05 CSS pixels in normalized device coordinates
      const left=surfaceHit(nx-dx,ny);
      side=printSurfaces.get(left?.object);
      if(!side || !left.uv1 || left.distance>=hit.distance)return null;
      const right=surfaceHit(nx+dx,ny);
      if(right?.object!==left.object || !right.uv1 || right.distance>=hit.distance ||
        left.uv1.distanceTo(right.uv1)>.005)return null;
      uv=left.uv1.clone().lerp(right.uv1,.5);
    }
    if(!side || !uv || uv.x<0 || uv.x>1 || uv.y<0 || uv.y>1)return null;
    // Authored textures upload with flipY disabled. The UV chart already runs top to bottom.
    return {side,x:uv.x*100,y:uv.y*100};
  }

  function chartLocalPoint(mesh,x,y) {
    const {geometry}=mesh;
    const uv=geometry.getAttribute('jcnArtworkUV');
    const vertices=geometry.getAttribute('position');
    const index=geometry.getIndex();
    const u=x/100,v=y/100;
    // Invert the same UV triangles sampled by the print material.
    for(let i=0;i<index.count;i+=3){
      const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
      const abx=uv.getX(b)-uv.getX(a),aby=uv.getY(b)-uv.getY(a);
      const acx=uv.getX(c)-uv.getX(a),acy=uv.getY(c)-uv.getY(a);
      const det=abx*acy-aby*acx;
      if(Math.abs(det)<1e-9)continue;
      const dx=u-uv.getX(a),dy=v-uv.getY(a);
      const wb=(dx*acy-dy*acx)/det,wc=(abx*dy-aby*dx)/det,wa=1-wb-wc;
      if(Math.min(wa,wb,wc)<-1e-5)continue;
      return new THREE.Vector3().fromBufferAttribute(vertices,a).multiplyScalar(wa)
        .addScaledVector(new THREE.Vector3().fromBufferAttribute(vertices,b),wb)
        .addScaledVector(new THREE.Vector3().fromBufferAttribute(vertices,c),wc);
    }
    return null;
  }

  function selectedPrint() {
    const selected=window.JCNStudioDesign?.selected();
    const item=selected && paintedLayers[selected.side]?.find(({layer})=>layer.id===selected.id);
    if(!item)return null;
    const {side}=selected;
    const box=bridge.artwork.footprint(renderTextures[side].canvas.getContext('2d'),item.layer,item.image);
    if(!box)return null;
    const mesh=[...printSurfaces].find(([,name])=>name===side)?.[0];
    return mesh ? {selected,side,mesh,box,locked:item.layer.locked} : null;
  }

  function projectSelectedArtwork() {
    const print=selectedPrint();
    if(!print || print.locked)return null;
    const {selected,side,mesh,box}=print;
    const bounds=viewport.getBoundingClientRect();
    const project=(x,y)=>{
      const local=chartLocalPoint(mesh,x,y);
      if(!local)return null;
      const ndc=local.applyMatrix4(mesh.matrixWorld).project(camera);
      return {x:(ndc.x+1)*bounds.width/2,y:(1-ndc.y)*bounds.height/2};
    };
    const center=project(box.x,box.y);
    if(!center)return null;
    const hit=printPoint({clientX:bounds.left+center.x,clientY:bounds.top+center.y});
    if(hit?.side!==side || Math.hypot(hit.x-box.x,hit.y-box.y)>2)return null;
    const sx=box.x>98?-1:1,sy=box.y>98?-1:1;
    const px=project(box.x+sx,box.y),py=project(box.x,box.y+sy);
    if(!px || !py)return null;
    const horizontal={x:(px.x-center.x)/sx,y:(px.y-center.y)/sx};
    const vertical={x:(py.x-center.x)/sy,y:(py.y-center.y)/sy};
    const determinant=horizontal.x*vertical.y-horizontal.y*vertical.x;
    // Edge-on or occluded prints leave the inspector available for precise adjustment.
    if(Math.abs(determinant)<.2)return null;
    return { ...selected,box,center,horizontal,vertical,determinant,width:bounds.width,height:bounds.height };
  }

  function gripPosition(frame,x,y) {
    const h=frame.horizontal,v=frame.vertical;
    const dx=h.x*x+v.x*y,dy=h.y*x+v.y*y;
    const distance=Math.hypot(dx,dy) || 1;
    const extension=Math.max(distance+25,50)/distance;
    return {x:THREE.MathUtils.clamp(frame.center.x+dx*extension,26,frame.width-26),
      y:THREE.MathUtils.clamp(frame.center.y+dy*extension,26,frame.height-26)};
  }

  function updateHandles() {
    if(focusButton){
      const selected=isDesignPreview() && window.JCNStudioDesign?.selected();
      focusButton.hidden=!selected || !paintedLayers[selected.side]?.some(({layer})=>layer.id===selected.id);
    }
    if(!handles || artworkGesture?.kind)return;
    const enabled=handleToggle?.getAttribute('aria-pressed')!=='false';
    handleFrame=!panMode && isSurfaceEditing() && enabled ? projectSelectedArtwork() : null;
    handles.hidden=!handleFrame;
    if(!handleFrame)return;
    const {box,height}=handleFrame;
    const halfW=box.width/2,halfH=box.height/2;
    const scale=gripPosition(handleFrame,halfW*box.cos-halfH*box.sin,halfW*box.sin+halfH*box.cos);
    const rotate=gripPosition(handleFrame,halfH*box.sin,-halfH*box.cos);
    if(Math.hypot(scale.x-rotate.x,scale.y-rotate.y)<48)rotate.y=scale.y+(scale.y<height/2?50:-50);
    for(const button of gripButtons){
      const point=button.dataset.artworkHandle==='scale'?scale:rotate;
      button.style.left=`${point.x}px`;
      button.style.top=`${point.y}px`;
    }
  }

  function gripVector(frame,bounds,event) {
    const dx=event.clientX-bounds.left-frame.center.x,dy=event.clientY-bounds.top-frame.center.y;
    const h=frame.horizontal,v=frame.vertical,d=frame.determinant;
    return {x:(dx*v.y-dy*v.x)/d,y:(h.x*dy-h.y*dx)/d};
  }

  function currentHandleFrame() {
    const selected=window.JCNStudioDesign?.selected();
    if (!handleFrame || selected?.id!==handleFrame.id || selected.side!==handleFrame.side) return null;
    const layer=bridge.layers()[selected.side].find(item=>item.id===selected.id);
    return layer && !layer.hidden && !layer.locked && layer.opacity!==0 ? handleFrame : null;
  }

  function startArtworkGesture(event,target,drag,detail) {
    emptyPointer=null;
    event.preventDefault();
    event.stopImmediatePropagation();
    target.focus({preventScroll:true});
    // Both floating grips and the artwork itself use the stable canvas as capture owner.
    viewport.setPointerCapture(event.pointerId);
    artworkGesture={id:event.pointerId,drag,x:event.clientX,y:event.clientY,moved:false,...detail};
    orbit.enabled=false;
    setSpin(false);
    viewport.classList.toggle('jcn-artwork-dragging',drag.movable);
  }

  function finishArtworkGesture(commit) {
    if(!artworkGesture)return;
    const {id,drag,point,stack,moved}=artworkGesture;
    artworkGesture=null;
    orbit.enabled=true;
    viewport.classList.remove('jcn-artwork-dragging');
    if(viewport.hasPointerCapture(id))viewport.releasePointerCapture(id);
    drag.finish(commit);
    if(commit && point && !moved){
      const ids=stack.map(layer=>layer.id).join(',');
      const repeat=lastPick?.side===point.side && lastPick.ids===ids && Math.hypot(lastPick.x-point.x,lastPick.y-point.y)<4;
      if(repeat && stack.length>1){
        const selected=window.JCNStudioDesign?.selected();
        const index=stack.findIndex(layer=>layer.id===selected?.id);
        window.JCNStudioDesign?.selectSurfaceLayer(point.side,stack[(index+1)%stack.length].id);
      }
      lastPick={...point,ids};
    } else lastPick=null;
    requestRender();
  }

  function moveArtworkGesture(event) {
    const gesture=artworkGesture;
    gesture.moved ||= Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>3;
    if(!gesture.moved || !gesture.drag.movable)return;
    if(gesture.kind){
      const {kind,frame,bounds,from,drag}=gesture;
      const to=gripVector(frame,bounds,event);
      if(kind==='scale' || Math.hypot(to.x,to.y)>.1)drag.set(kind,bridge.artwork.handleValue(kind,drag.initial[kind],from,to));
      return;
    }
    const point=printPoint(event);
    if(point?.side===gesture.point.side)gesture.drag.move(point.x-gesture.point.x,point.y-gesture.point.y);
  }

  function bindCameraGestures() {
    // OrbitControls still owns one-finger rotation. Zoom and pan share one
    // optical scale across wheel, buttons and pinch, including over artwork.
    orbit.enableZoom=false;
    const touches=new Map();
    let pinching=false, panPointer=null;
    const position=e=>({x:e.clientX,y:e.clientY});
    const pinch=()=>{
      const [a,b]=touches.values();
      return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,span:Math.hypot(a.x-b.x,a.y-b.y)};
    };
    const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
    viewport.addEventListener('wheel',e=>{
      if(!visibleHalfSize || artworkGesture)return;
      e.preventDefault();
      setSpin(false);
      const unit=e.deltaMode===1 ? 16 : e.deltaMode===2 ? viewport.clientHeight : 1;
      const delta=THREE.MathUtils.clamp(e.deltaY*unit,-240,240);
      setMagnification(camera.zoom*Math.exp(-delta*.0025));
    },{passive:false});
    host.addEventListener('pointerdown',e=>{
      if(!visibleHalfSize || !viewport.contains(e.target) && !handles?.contains(e.target))return;
      if(e.pointerType==='touch'){
        touches.set(e.pointerId,position(e));
        if(touches.size>1){
          stop(e);
          const first=artworkGesture?.id;
          finishArtworkGesture(false);
          emptyPointer=panPointer=null;
          setSpin(false);
          pinching=true;
          if(first!=null)viewport.setPointerCapture(first);
          viewport.setPointerCapture(e.pointerId);
          return;
        }
      }
      if(artworkGesture)return;
      if(panMode || e.button===2 || e.button===0 && e.shiftKey){
        stop(e);
        setSpin(false);
        panPointer={id:e.pointerId,...position(e)};
        viewport.setPointerCapture(e.pointerId);
      }
    },true);
    window.addEventListener('pointermove',e=>{
      if(touches.has(e.pointerId)){
        const previous=touches.size===2 ? pinch() : null;
        touches.set(e.pointerId,position(e));
        if(pinching){
          stop(e);
          if(previous){
            const next=pinch();
            if(previous.span>4 && next.span>4)setMagnification(camera.zoom*next.span/previous.span);
            panBy(next.x-previous.x,next.y-previous.y);
          }
          return;
        }
      }
      if(panPointer?.id===e.pointerId){
        stop(e);
        panBy(e.clientX-panPointer.x,e.clientY-panPointer.y);
        Object.assign(panPointer,position(e));
      }
    },true);
    const release=e=>{
      touches.delete(e.pointerId);
      if(!touches.size)pinching=false;
      if(panPointer?.id===e.pointerId)panPointer=null;
    };
    for(const event of ['pointerup','pointercancel'])window.addEventListener(event,release,true);
    window.addEventListener('blur',()=>{touches.clear();pinching=false;panPointer=null;});
    focusButton?.addEventListener('click',focusSelection);
  }

  if(surfaceArtwork){
    bindCameraGestures();
    handleToggle?.addEventListener('click',()=>{
      const enabled=handleToggle.getAttribute('aria-pressed')!=='true';
      handleToggle.setAttribute('aria-pressed',String(enabled));
      if(!enabled && handles){handles.hidden=true;handleFrame=null;}
      requestRender();
    });
    document.addEventListener('keydown',event=>{
      if(event.key!=='Escape' || !artworkGesture)return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finishArtworkGesture(false);
    },true);
    printToggle?.addEventListener('click',()=>{
      const enabled=printToggle.getAttribute('aria-pressed')!=='true';
      printToggle.setAttribute('aria-pressed',String(enabled));
      syncEditingAccess();
      schedulePaint();
    });
    viewport.addEventListener('pointerdown',event=>{
      if(artworkGesture){event.stopImmediatePropagation();return;}
      if(!isSurfaceEditing() || event.button!==0)return;
      if(!event.isPrimary){if(emptyPointer)emptyPointer.moved=true;return;}
      const point=printPoint(event);
      const stack=point ? bridge.artwork.hitLayers(renderTextures[point.side].canvas.getContext('2d'),
        paintedLayers[point.side],point,event.pointerType==='touch'?3:1.5) : [];
      const selected=window.JCNStudioDesign?.selected();
      const current=selected?.side===point?.side && stack.find(layer=>layer.id===selected?.id);
      const layer=current || stack[0];
      const drag=layer && window.JCNStudioDesign?.beginSurfaceTransform(point.side,layer.id);
      if(!drag){
        emptyPointer={id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};
        return;
      }
      startArtworkGesture(event,viewport,drag,{point,stack});
    },true);
    for(const button of gripButtons){
      const kind=button.dataset.artworkHandle;
      button.addEventListener('pointerdown',event=>{
        if(artworkGesture || !isSurfaceEditing() || !event.isPrimary || event.button!==0)return;
        const frame=currentHandleFrame();
        if(!frame)return;
        const bounds=viewport.getBoundingClientRect();
        const from=gripVector(frame,bounds,event);
        if(Math.hypot(from.x,from.y)<.1)return;
        const drag=window.JCNStudioDesign?.beginSurfaceTransform(frame.side,frame.id);
        if(drag?.movable)startArtworkGesture(event,button,drag,{kind,frame,bounds,from});
      });
      button.addEventListener('keydown',event=>{
        const direction={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[event.key];
        if(!direction || artworkGesture || !isSurfaceEditing())return;
        const frame=currentHandleFrame();
        if(!frame)return;
        const drag=window.JCNStudioDesign?.beginSurfaceTransform(frame.side,frame.id);
        if(!drag?.movable)return;
        event.preventDefault();
        const step=event.shiftKey?10:1;
        drag.set(kind,drag.initial[kind]+direction*step);
        drag.finish(true);
      });
    }
    // Follow the active pointer through capture changes between the overlay and canvas.
    window.addEventListener('pointermove',event=>{
      if(artworkGesture?.id===event.pointerId){
        event.preventDefault();
        event.stopImmediatePropagation();
        if(event.pointerType==='mouse' && !(event.buttons&1))finishArtworkGesture(false);
        else moveArtworkGesture(event);
      } else if(emptyPointer?.id===event.pointerId){
        emptyPointer.moved ||= Math.hypot(event.clientX-emptyPointer.x,event.clientY-emptyPointer.y)>3;
      }
    },true);
    for(const type of ['pointerup','pointercancel']){
      window.addEventListener(type,event=>{
        if(artworkGesture?.id===event.pointerId){
          event.stopImmediatePropagation();
          if(type==='pointerup')moveArtworkGesture(event);
          finishArtworkGesture(type==='pointerup');
        } else if(emptyPointer?.id===event.pointerId){
          if(type==='pointerup' && !emptyPointer.moved){
            lastPick=null;
            window.JCNStudioDesign?.clearSelection();
          }
          emptyPointer=null;
        }
      },true);
    }
    window.addEventListener('blur',()=>{emptyPointer=null;finishArtworkGesture(false);});
    host.addEventListener('dragstart',event=>{if(artworkGesture)event.preventDefault();});
    viewport.addEventListener('keydown',event=>{
      if(!isSurfaceEditing())return;
      const direction={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[event.key];
      const step=event.shiftKey?5:1;
      if(direction && window.JCNStudioDesign?.nudgeSelection(direction[0]*step,direction[1]*step))event.preventDefault();
    });
    viewport.addEventListener('webglcontextlost',event=>{
      event.preventDefault();
      contextLost=true;
      finishArtworkGesture(false);
      setArtworkSupport('unavailable');
    });
    viewport.addEventListener('webglcontextrestored',()=>{
      contextLost=false;
      if(renderTextures.front && renderTextures.back)setArtworkSupport('ready');
      schedulePaint();
    });
  }

  function updatePresentation() {
    if(!surfaceArtwork)return;
    // A raised key and opposing fill model the existing seams and folds on both sides.
    if(cottonPilot){
      renderer.toneMappingExposure=1.09;
      light1.intensity=1.52;
      light1.groundColor.setHex(0x999a9c);
      light2.intensity=2.55;
      light2.position.set(-3.5,5,6);
      fill.intensity=2.3;
      fill.position.set(-3,3,-5);
    } else {
      renderer.toneMappingExposure=1.25;
      light1.intensity=authoredGarment ? 1.85 : 2.3;
      light1.groundColor.setHex(0x777b85);
      light2.intensity=3.2;
      light2.position.set(4,6,5);
      fill.intensity=authoredGarment ? 1.2 : 1.4;
      fill.position.set(-3,3,-5);
    }
    const garment=presentsGarment();
    for(const [mesh,originallyVisible] of avatarMeshes)mesh.visible=originallyVisible && !garment;
    if(shirtPreview && !authoredGarment)shirtPreview.visible=garment;
    stage.dataset.modelPresentation=garment?'garment':isShirtFrame()?'avatar-detail':'avatar';
    renderer.domElement.setAttribute('aria-label',garment?'Rotatable 3D garment':'Rotatable 3D avatar');
  }

  function showModelStatus() {
    const label=presentsGarment()?(authoredGarment?'3D '+product()?.name:'3D T-shirt'):isShirtFrame()?'Avatar shirt detail':'Full avatar';
    const detail=surfaceArtwork
      ? (artworkSupported?'Front and back preview':'Surface artwork unavailable for this model')
      : 'Approximate print placement';
    const selected=product();
    const color=mappedShirtColor ? selected.color
      : (selected?.color||'Color')+' unavailable in 3D. Showing '+(surfaceArtwork?'neutral':'original')+' fabric';
    if (isShirtFrame() && presentsGarment() && mappedShirtColor && surfaceArtwork && artworkSupported) {
      setStatus(label+' · '+selected.size+' / '+color);
      return;
    }
    const finish=mattePrint && artworkSupported?' Matte finish.':'';
    setStatus(label+' · '+(selected?.size||'')+' / '+color+' · '+detail+'.'+finish);
  }


  function setMagnification(value) {
    if(!Number.isFinite(value))return;
    camera.zoom=THREE.MathUtils.clamp(value,minZoom,maxZoom);
    camera.updateProjectionMatrix();
    const level=$('jcnZoomLevel');
    if(level)level.textContent=Number(camera.zoom.toFixed(1))+'×';
    $('zoomPlus').disabled=camera.zoom>=maxZoom;
    $('zoomMinus').disabled=camera.zoom<=minZoom;
    // Smaller angular steps keep fine work controllable at high magnification.
    orbit.rotateSpeed=1/Math.sqrt(camera.zoom);
    requestRender();
  }

  function setPanMode(active) {
    panMode=active;
    panButton?.setAttribute('aria-pressed',String(active));
    viewport.classList.toggle('jcn-pan-mode',active);
    requestRender();
  }

  function setSpin(active) {
    autoRotate=orbit.autoRotate=active;
    orbit.autoRotateSpeed=1.5;
    spinButton?.setAttribute('aria-pressed',String(active));
    requestRender();
  }

  function setPivot(point,direction) {
    orbit.target.copy(point);
    const radius=visibleHalfSize.length();
    orbit.minDistance=radius*1.05+frameCenter.distanceTo(point);
    orbit.maxDistance=Math.max(fitDistance*2.6,orbit.minDistance);
    const distance=Math.max(fitDistance,orbit.minDistance);
    camera.position.copy(point).addScaledVector(direction,distance);
    camera.near=radius*.01;
    camera.far=orbit.maxDistance+3*radius;
    camera.updateProjectionMatrix();
    orbit.update();
    camera.updateMatrixWorld();
  }

  function panBy(dx,dy) {
    if(!visibleHalfSize || (!dx && !dy))return;
    // Only accept pivots on visible geometry, so a drag cannot lose the model.
    const point=surfaceHit(-2*dx/viewport.clientWidth,2*dy/viewport.clientHeight)?.point;
    if(point)setPivot(point,camera.position.clone().sub(orbit.target).normalize());
  }

  function focusSelection() {
    if(!isDesignPreview() || !visibleHalfSize || artworkGesture)return;
    const selection=selectedPrint();
    if(!selection)return;
    const {side,mesh,box}=selection;
    const point=chartLocalPoint(mesh,box.x,box.y)?.applyMatrix4(mesh.matrixWorld);
    if(!point){
      setStatus('Move the artwork inside the print area to focus on it.');
      return;
    }
    setPanMode(false);
    view(side);
    setPivot(point,camera.position.clone().sub(orbit.target).normalize());
    // Sample rotated edges on the authored UV chart. Project at 1× so both
    // axes, the real depth of the fabric and the viewport aspect count.
    camera.zoom=1;
    camera.updateProjectionMatrix();
    let extent=0;
    for(const x of [-.5,0,.5]){
      for(const y of [-.5,0,.5]){
        const u=box.x+x*box.width*box.cos-y*box.height*box.sin;
        const v=box.y+x*box.width*box.sin+y*box.height*box.cos;
        const p=chartLocalPoint(mesh,u,v)?.applyMatrix4(mesh.matrixWorld).project(camera);
        if(p)extent=Math.max(extent,Math.abs(p.x),Math.abs(p.y));
      }
    }
    setMagnification(extent>0 ? .68/extent : 1);
    showModelStatus();
  }

  let cameraFill = .9;
  let framedStep;

  function fittedDistance(direction, fill) {
    const right = new THREE.Vector3().crossVectors(camera.up,direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction,right);
    const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov)/2);
    const horizontal = right.multiplyScalar(1/(tangent*camera.aspect*fill));
    const vertical = up.multiplyScalar(1/(tangent*fill));
    const extent = axis => Math.abs(axis.x)*visibleHalfSize.x
      + Math.abs(axis.y)*visibleHalfSize.y + Math.abs(axis.z)*visibleHalfSize.z;
    // Project the world bounds against all four perspective-frustum planes.
    return Math.max(
      extent(direction.clone().add(horizontal)),
      extent(direction.clone().sub(horizontal)),
      extent(direction.clone().add(vertical)),
      extent(direction.clone().sub(vertical)),
      extent(direction)+2*camera.near
    );
  }

  function applyStudioFrame(direction, pivot=frameCenter) {
    fitDistance=fittedDistance(direction,cameraFill);
    setPivot(pivot,direction);
  }

  function frame(keepZoom=false) {
    if(!garmentRoot)return;
    if(surfaceArtwork && (!host.clientWidth || !host.clientHeight)){
      framedStep=undefined;
      return;
    }
    const shirt=isShirtFrame();
    const direction=camera.position.clone().sub(orbit.target);
    const zoom=keepZoom && fitDistance ? direction.length()/fitDistance : 1;
    if(direction.lengthSq()<.01)direction.set(0,0,1);
    direction.normalize();
    garmentRoot.updateWorldMatrix(true,true);
    // The verified shirt detail box includes both sleeves and the hem.
    const standalone=presentsGarment();
    const bounds=standalone ? new THREE.Box3().setFromObject(shirtPreview,true)
      : shirt ? new THREE.Box3(new THREE.Vector3(-.335,.82,-.17),new THREE.Vector3(.335,1.49,.21)).applyMatrix4(rawScene.matrixWorld)
        : new THREE.Box3().setFromObject(garmentRoot,surfaceArtwork);
    const size=bounds.getSize(new THREE.Vector3());
    const center=bounds.getCenter(new THREE.Vector3());
    camera.aspect=(host.clientWidth||600)/(host.clientHeight||700);
    camera.updateProjectionMatrix();
    if(surfaceArtwork){
      const retain=keepZoom && visibleHalfSize && framedStep===bridge.step();
      const pivot=retain ? orbit.target.clone().sub(frameCenter).multiplyScalar(size.length()/(2*visibleHalfSize.length())).add(center) : center;
      frameCenter.copy(center);
      visibleHalfSize=size.multiplyScalar(.5);
      if(!retain){
        setMagnification(1);
        setPanMode(false);
      }
      framedStep=bridge.step();
      cameraFill=bridge.step()==='review' ? .92 : shirt && bridge.step()==='design' ? .94 : shirt ? .88 : .87;
      orbit.minPolarAngle=Math.PI*.26;
      orbit.maxPolarAngle=Math.PI*.74;
      applyStudioFrame(direction,pivot);
      return;
    }

    orbit.target.copy(center);
    const vertical=THREE.MathUtils.degToRad(camera.fov)/2;
    const horizontal=Math.atan(Math.tan(vertical)*camera.aspect);
    const shirtDistance=size.length()/2/Math.sin(Math.min(vertical,horizontal))*1.05;
    fitDistance=shirt ? shirtDistance*1.06
      : Math.max(size.y/2/Math.tan(vertical),size.x/2/Math.tan(horizontal),1.5)*1.28+size.z/2;
    orbit.minDistance=shirt ? shirtDistance : Math.max(1,fitDistance*.26);
    orbit.maxDistance=Math.max(12,fitDistance*2.6);
    const distance=THREE.MathUtils.clamp(fitDistance*zoom,orbit.minDistance,orbit.maxDistance);
    camera.position.copy(center).addScaledVector(direction,distance);
    orbit.update();
  }

  function view(angle) {
    finishArtworkGesture(false);
    if (!garmentRoot)return;
    const theta=angles[angle];
    if (theta===undefined) {
      if(angle==='360')setSpin(true);
      return;
    }
    setSpin(false);
    const dist=camera.position.distanceTo(orbit.target);
    if(surfaceArtwork && visibleHalfSize){
      const damping=orbit.enableDamping;
      // Flush any unfinished drag before applying a level cardinal view.
      orbit.enableDamping=false;
      orbit.update();
      applyStudioFrame(new THREE.Vector3(Math.sin(theta),0,Math.cos(theta)));
      orbit.enableDamping=damping;
      requestRender();
      return;
    }
    const next=Math.max(fullAvatarButton ? orbit.minDistance : 2.7,dist);
    camera.position.set(orbit.target.x+Math.sin(theta)*next,orbit.target.y,orbit.target.z+Math.cos(theta)*next);
    orbit.update();
  }

  function syncViewButtons() {
    if(surfaceArtwork)return;
    const avatar=mode==='3d';
    const shirtSelected=avatar && (!fullAvatarButton || framing==='shirt');
    for(const [button,selected] of [
      [realButton,shirtSelected],[fullAvatarButton,avatar && framing==='full'],[placeButton,!avatar]
    ]){
      if(!button)continue;
      button.classList.toggle('active',selected);
      button.setAttribute('aria-pressed',String(selected));
    }
    if(fullAvatarButton)realButton.disabled=product()?.category!=='T-Shirt';
  }

  function showPhoto(selected,message) {
    window.JCNStudio3DReady=false;
    host.hidden=true;fallback.hidden=false;
    const image=selected?.image || (surfaceArtwork ? '' : defaultFallbackImage);
    if(surfaceArtwork){
      if(fallbackImage.getAttribute('src')!==image)fallbackImage.hidden=!image;
      fallbackDetail.textContent=fallbackImage.hidden
        ? (selected ? 'Catalog photo unavailable.' : '')
        : 'Showing the catalog photo.';
    }
    if(image)fallbackImage.src=image;
    else fallbackImage.removeAttribute('src');
    fallbackImage.alt=selected?.name||'Selected apparel';
    fallbackTitle.textContent=surfaceArtwork ? message : selected?.name||'No customizable apparel selected';
    modelState='photo';
    if(surfaceArtwork)stage.dataset.modelPresentation='photo';
    stage.classList.remove('jcn-3d-mode','jcn-place-mode');
    stage.classList.add('jcn-photo-mode');
    setStatus(message);
    syncViewButtons();
  }

  function showModel() {
    if(!garmentRoot)return;
    modelState='ready';
    host.hidden=false;fallback.hidden=true;
    mode='3d';
    stage.classList.remove('jcn-place-mode','jcn-photo-mode');
    stage.classList.add('jcn-3d-mode');
    syncViewButtons();
    window.JCNStudio3DReady=true;
    syncSize();
    updatePresentation();
    frame();
    view(fullAvatarButton ? bridge.view() : bridge.view()==='back'?'back':'front');
    showModelStatus();
    requestRender();
  }

  const selectedModelKey=selected=>surfaceArtwork ? selected?.model?.id ?? null : selected?.category ?? null;

  async function loadModel({category,model,name},key,token) {
    const paths=surfaceArtwork ? (model?[model.path]:[]) : (MODEL_PATHS[category]||[]);
    for(const path of paths){
      if(failedPaths.has(path))continue;
      try {
        setStatus('Loading '+(surfaceArtwork ? name : category)+' 3D model…');
        const gltf=await loader.loadAsync(new URL(path,import.meta.url).href);
        if(token!==loadId){
          disposeMeshes(gltf.scene);
          return;
        }
        disposeCurrent();
        rawScene=gltf.scene;
        const fitted=fitLoadedAvatar(rawScene);
        const supported=surfaceArtwork && model?.garmentNode
          ? prepareAuthoredGarment(rawScene,model)
          : category==='T-Shirt' && prepareClothingMaterials(rawScene,surfaceArtwork && model?.chart==='reference-tee-torso-v1');
        if(surfaceArtwork && (!supported || !shirtPreview || model?.avatar!=='bundled-static-avatar')){
          fitted.clear();
          throw new Error('Assigned garment failed its mesh or artwork profile checks');
        }
        if(category==='T-Shirt' && !surfaceArtwork){
          createLegacyPrintPlane('front');
          createLegacyPrintPlane('back');
        }
        garmentRoot=fitted;
        scene.add(garmentRoot);
        currentCategory=category;
        currentModelKey=key;
        setArtworkSupport(supported?'ready':'unavailable');
        if(mode==='placement'){
          window.JCNStudio3DReady=true;
          syncSize();
          setShirtTint(product()?.color);
        } else showModel();
        schedulePaint();
        return;
      } catch(error){
        disposeCurrent();
        console.warn('JCN model not available:',path,error);
        failedPaths.add(path);
      }
    }
    if(token===loadId){
      setArtworkSupport('unavailable');
      showPhoto(product(),surfaceArtwork?'The assigned 3D model could not be loaded.':'No verified 3D model for this garment. Showing the catalog photo.');
    }
  }

  async function selectionChanged() {
    const selected=product();
    const key=selectedModelKey(selected);
    if(!key){
      setShirtTint('');
      loadId++;
      loadingModelKey=null;
      currentCategory=null;
      disposeCurrent();
      if(selected)setArtworkSupport('unavailable');
      showPhoto(selected,selected
        ? '3D preview unavailable for this product.'
        : 'Choose a product to begin.');
      return;
    }
    setShirtTint(selected.color);
    if(key===currentModelKey && garmentRoot){
      syncSize();
      if(mode==='3d' && (!surfaceArtwork || framedStep===bridge.step()))frame(true);
      if(modelState!=='ready' && mode!=='placement')showModel();
      else if(mode==='3d')showModelStatus();
      requestRender();
      return;
    }
    if(key===loadingModelKey)return;
    const token=++loadId;
    loadingModelKey=key;
    disposeCurrent();
    currentCategory=null;
    setArtworkSupport('loading');
    showPhoto(selected,'Loading the assigned garment model…');
    try {await loadModel(selected,key,token);}
    finally {if(token===loadId)loadingModelKey=null;}
  }

  function setMode(next,nextFraming=framing) {
    finishArtworkGesture(false);
    if(next==='placement' && !surfaceArtwork) {
      if(!product() || product().category!=='T-Shirt') {
        setStatus('Use the 2D editor to position artwork on this item.');
        return;
      }
      mode='placement';
      framing=nextFraming;
      stage.classList.remove('jcn-3d-mode','jcn-photo-mode');
      stage.classList.add('jcn-place-mode');
      host.hidden=true;fallback.hidden=true;
      setStatus('Drag artwork on the placement preview. Switch to 3D to check the approximate print.');
    } else {
      const selected=product();
      const garmentView=selected?.category==='T-Shirt' || (surfaceArtwork && selected?.model?.garmentNode);
      const frameName=nextFraming==='shirt' && garmentView?'shirt':'full';
      const matching=garmentRoot && currentModelKey===selectedModelKey(selected);
      if(matching && mode==='3d' && modelState==='ready' && framing===frameName && (!surfaceArtwork || framedStep===bridge.step())){
        requestRender();
        return;
      }
      mode='3d';
      framing=frameName;
      if(matching)showModel();
      else if(artworkState!=='loading' && (!surfaceArtwork || modelState!=='photo'))showPhoto(selected,'No verified 3D preview for this product.');
    }
    syncViewButtons();
  }

  function command(action) {
    if(artworkGesture)return;
    if(mode==='placement')setMode('3d');
    if(!garmentRoot || modelState==='photo') {
      setStatus('3D controls are unavailable for this product.');
      return;
    }
    if(action==='zoomIn'||action==='zoomOut') {
      if(surfaceArtwork){
        setSpin(false);
        setMagnification(camera.zoom*(action==='zoomIn' ? Math.SQRT2 : Math.SQRT1_2));
      } else {
        const dist=camera.position.clone().sub(orbit.target);
        camera.position.copy(orbit.target).add(dist.multiplyScalar(action==='zoomIn' ? .82 : 1.22));
        orbit.update();
      }
    } else if(action==='autoRotate') {
      setSpin(!autoRotate);
    } else if(action==='reset') {
      setSpin(false);
      frame();
      view(fullAvatarButton && bridge.step()==='review' && bridge.view()==='back' ? 'back' : 'front');
    } else if(action==='move') {
      if(surfaceArtwork)setPanMode(!panMode);
      else setStatus('Drag on the model to rotate. Scroll or use +/− for zoom.');
    } else if(action==='addView') {
      setStatus('Use Front, Back, Left, Right or 360° to inspect the garment.');
    }
  }

  function resize() {
    const width=host.clientWidth||1,height=host.clientHeight||1;
    renderer.setSize(width,height,false);
    camera.aspect=width/height;
    camera.updateProjectionMatrix();
  }

  function requestRender() {
    if(!renderFrame)renderFrame=requestAnimationFrame(render);
  }

  function render() {
    renderFrame=0;
    if(document.hidden || stage.hidden || host.hidden || mode!=='3d'||!garmentRoot) return;
    if(!resizeIfNeeded())return;
    if(!artworkGesture)orbit.update();
    renderer.render(scene,camera);
    updateHandles();
    if(orbit.autoRotate)requestRender();
  }

  let lastW=0,lastH=0;
  function resizeIfNeeded() {
    const w=host.clientWidth,h=host.clientHeight;
    if(!w || !h)return false;
    if(w!==lastW || h!==lastH){
      finishArtworkGesture(false);
      lastW=w;lastH=h;resize();
      if(fullAvatarButton && garmentRoot)frame(!surfaceArtwork || framedStep===bridge.step());
    }
    if(surfaceArtwork && framedStep!==bridge.step())frame();
    return true;
  }

  const observer=new ResizeObserver(requestRender);
  observer.observe(host);
  orbit.addEventListener('change',requestRender);
  document.addEventListener('visibilitychange',requestRender);
  if(!surfaceArtwork){
    realButton.onclick=()=>setMode('3d',fullAvatarButton?'shirt':'full');
    if(fullAvatarButton)fullAvatarButton.onclick=()=>setMode('3d','full');
    placeButton.onclick=()=>setMode('placement');
  }
  window.addEventListener('jcn:studio3d-selection',selectionChanged);
  window.addEventListener('jcn:studio-print-guides',schedulePaint);
  window.addEventListener('jcn:studio3d-layers',()=>{
    if (handles && !currentHandleFrame()) {
      handles.hidden=true;
      handleFrame=null;
    }
    schedulePaint();
  });
  window.addEventListener('jcn:studio3d-view-mode',()=>{
    finishArtworkGesture(false);
    syncEditingAccess();
    schedulePaint();
  });
  window.addEventListener('jcn:studio3d-view',event=>{
    lastPick=null;
    if (mode==='placement')setMode('3d');
    if(!surfaceArtwork && fullAvatarButton && bridge.step()==='review' && isShirtFrame())frame();
    view(event.detail?.view);
  });
  window.addEventListener('jcn:studio3d-step',event=>{
    if(event.detail?.step==='bodyfit')return;
    finishArtworkGesture(false);
    emptyPointer=null;
    lastPick=null;
    syncEditingAccess();
    if(surfaceArtwork)schedulePaint();
    requestRender();
  });
  window.JCNStudio3D={
    setMode,command,repaint:schedulePaint,framing:()=>framing,
    supportsSurfaceArtwork:()=>artworkSupported,surfaceState:()=>artworkState,directArtworkAvailable,
    supportsStandaloneGarment:()=>Boolean(shirtPreview)
  };
  window.JCNStudio3DReady=false;
  setMode('3d',fullAvatarButton && ['design','review'].includes(bridge.step())?'shirt':framing);
  selectionChanged();
  requestRender();
}
