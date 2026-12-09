
/* =========================================================
   JCN GRAPHIC DESIGNER - READ-ONLY 3D PREVIEW

   Uses verified garment profiles and submitted PNG artwork.
   No design modification, upload or database mutation.
========================================================= */

import * as THREE from "three";

import {
  OrbitControls
} from "three/addons/controls/OrbitControls.js";

import {
  GLTFLoader
} from "three/addons/loaders/GLTFLoader.js";

/* =========================================================
   01. GARMENT COLORS
========================================================= */

const COLOR_HEX = Object.freeze({
  black: "#161616",
  white: "#f4f4ee",
  "navy blue": "#24374c",
  blue: "#2770a9",
  red: "#a92430",
  maroon: "#6d2638",
  gray: "#888888",
  grey: "#888888",
  cream: "#e9e1cf",
  mustard: "#d4ac3b",
  "army green": "#516340",
  "dark green": "#264d38",
  "deep royal": "#264ead",
  pink: "#e3a9b4",
  brown: "#8d5b38",
  rust: "#b65e3c",
  mint: "#91c8b7",
  taupe: "#a98d76"
});

let active = null;

/* =========================================================
   02. DISPOSE PREVIOUS VIEWER
========================================================= */

function dispose() {
  const previous = active;

  active = null;

  previous?.cleanup?.();
}

/* =========================================================
   03. RESOURCE CLEANUP
========================================================= */

function releaseAssets(root, proofTextures = []) {

  const geometries = new Set();
  const materials = new Set();
  const textures = new Set(proofTextures);

  root?.traverse(object => {

    if (!object.isMesh) return;

    if (object.geometry) {
      geometries.add(object.geometry);
    }

    for (const material of [object.material].flat()) {

      if (!material) continue;

      materials.add(material);

      for (const value of Object.values(material)) {

        if (value?.isTexture) {
          textures.add(value);
        }
      }
    }
  });

  geometries.forEach(value => value.dispose());

  materials.forEach(value => value.dispose());

  textures.forEach(value => value.dispose());
}

/* =========================================================
   04. SAFE DOM HELPERS
========================================================= */

function element(tag, className, text) {

  const node = document.createElement(tag);

  if (className) node.className = className;

  if (text !== undefined) {
    node.textContent = text;
  }

  return node;
}

function button(label, action) {

  const node = element("button", "", label);

  node.type = "button";

  node.addEventListener("click", action);

  return node;
}

/* =========================================================
   05. VERIFIED MODEL AND ARTWORK
========================================================= */

function resolveModel(studio, category) {

  const productId = studio?.garment?.productId;

  const profile = window.JCNStudioGarments?.resolve(
    studio?.model_id,
    category,
    productId
  );

  if (
    !profile ||
    !profile.garmentNode ||
    !profile.printMaterials?.front ||
    !profile.printMaterials?.back ||
    profile.artworkLayout !== "front-back-square-v1"
  ) {

    throw new Error(
      "A verified 3D garment model is unavailable."
    );
  }

  return profile;
}

function getProof(studio, side) {

  const proofs = (studio.proofs || []).filter(
    proof => proof.side === side
  );

  if (proofs.length !== 1) {

    throw new Error(
      `Submitted ${side} artwork is unavailable.`
    );
  }

  const url = new URL(proofs[0].url);

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password
  ) {

    throw new Error(
      "Invalid submitted artwork URL."
    );
  }

  return url.href;
}

/* =========================================================
   06. ARTWORK TEXTURE MAPPING

   Uses the authored garment's secondary UV chart.
   Preserves the original GLB fabric textures.
========================================================= */

function applyArtwork(mesh, texture) {

  const uv = mesh.geometry.getAttribute("uv1");

  if (!uv) {

    throw new Error(
      "The garment has no verified print UV chart."
    );
  }

  mesh.geometry.setAttribute(
    "jcnArtworkUV",
    uv
  );

  const material = mesh.material;

  material.customProgramCacheKey = () =>
    "JCN_DESIGNER_READONLY_ARTWORK_V1";

  material.onBeforeCompile = shader => {

    shader.uniforms.jcnArtwork = {
      value: texture
    };

    shader.vertexShader = shader.vertexShader

      .replace(
        "#include <common>",
        `#include <common>
        attribute vec2 jcnArtworkUV;
        varying vec2 vJcnArtworkUV;`
      )

      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vJcnArtworkUV = jcnArtworkUV;`
      );

    shader.fragmentShader = shader.fragmentShader

      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D jcnArtwork;
        varying vec2 vJcnArtworkUV;`
      )

      .replace(
        "#include <alphamap_fragment>",
        `#include <alphamap_fragment>
        if (gl_FrontFacing) {
          vec4 artwork = texture2D(
            jcnArtwork,
            vJcnArtworkUV
          );

          diffuseColor.rgb = mix(
            diffuseColor.rgb,
            artwork.rgb,
            artwork.a
          );
        }`
      );
  };

  material.needsUpdate = true;
}

/* =========================================================
   07. MAIN READ-ONLY VIEWER
========================================================= */

async function mount(host, studio, category, onMockups) {

  dispose();

  if (!host || !studio) return;

  const job = {};

  active = job;

  host.replaceChildren(
    element(
      "p",
      "jcn-viewer-message",
      "Loading submitted 3D design..."
    )
  );

  try {

    /* ===================================================
       08. RESOLVE SUBMITTED MODEL
    =================================================== */

    const profile = resolveModel(
      studio,
      category
    );

    const variants = studio.variants || [];

    if (!variants.length) {

      throw new Error(
        "Submitted garment variants are unavailable."
      );
    }

    const customerBase = new URL(
      "../../customer/html/",
      location.href
    );

    const modelUrl = new URL(
      profile.path,
      customerBase
    );

    if (modelUrl.origin !== location.origin) {

      throw new Error(
        "Unexpected garment model origin."
      );
    }

    const frontUrl = getProof(studio, "front");

    const backUrl = getProof(studio, "back");

    /* ===================================================
       09. LOAD GLB AND SUBMITTED ARTWORK
    =================================================== */

    const gltfLoader = new GLTFLoader();

    const textureLoader = new THREE.TextureLoader();

    textureLoader.setCrossOrigin("anonymous");

    const results = await Promise.allSettled([
      gltfLoader.loadAsync(modelUrl.href),
      textureLoader.loadAsync(frontUrl),
      textureLoader.loadAsync(backUrl)
    ]);

    const root =
      results[0].status === "fulfilled"
        ? results[0].value.scene
        : null;

    const front =
      results[1].status === "fulfilled"
        ? results[1].value
        : null;

    const back =
      results[2].status === "fulfilled"
        ? results[2].value
        : null;

    const proofTextures =
      [front, back].filter(Boolean);

    let renderer = null;

    let orbit = null;

    let observer = null;

    let cleaned = false;

    job.cleanup = () => {

      if (cleaned) return;

      cleaned = true;

      observer?.disconnect();

      orbit?.dispose();

      releaseAssets(root, proofTextures);

      renderer?.dispose();

      renderer?.forceContextLoss();
    };

    if (active !== job || !host.isConnected) {

      job.cleanup();

      return;
    }

    if (!root || !front || !back) {

      throw new Error(
        "Unable to load the model or submitted artwork. Reopen the request to refresh its preview links."
      );
    }

    for (const texture of proofTextures) {

      if (
        !texture.image?.width ||
        texture.image.width !== texture.image.height
      ) {

        throw new Error(
          "Invalid submitted print artwork dimensions."
        );
      }

      texture.colorSpace = THREE.SRGBColorSpace;

      // Match the customer Studio authored UV orientation.
      texture.flipY = false;

      texture.needsUpdate = true;
    }

    /* ===================================================
       10. FIND THE EXACT GARMENT
    =================================================== */

    const garment = root.getObjectByName(
      profile.garmentNode
    );

    if (!garment) {

      throw new Error(
        "The submitted garment could not be located."
      );
    }

    const garmentMeshes = new Set();

    const fabricMaterials = new Set();

    const printMeshes = {
      front: [],
      back: []
    };

    garment.traverse(mesh => {

      if (!mesh.isMesh) return;

      garmentMeshes.add(mesh);

      if (Array.isArray(mesh.material)) return;

      const name = mesh.material?.name || "";

      if (name.startsWith("Fabric_")) {

        fabricMaterials.add(mesh.material);
      }

      for (const side of ["front", "back"]) {

        if (
          name === profile.printMaterials[side]
        ) {

          printMeshes[side].push(mesh);
        }
      }
    });

    if (
      !printMeshes.front.length ||
      !printMeshes.back.length
    ) {

      throw new Error(
        "The required print surfaces are unavailable."
      );
    }

    // Hide the avatar and other unrelated geometry.
    root.traverse(mesh => {

      if (
        mesh.isMesh &&
        !garmentMeshes.has(mesh)
      ) {

        mesh.visible = false;
      }
    });

    /* ===================================================
       11. APPLY SUBMITTED ARTWORK
    =================================================== */

    for (const mesh of printMeshes.front) {

      applyArtwork(mesh, front);
    }

    for (const mesh of printMeshes.back) {

      applyArtwork(mesh, back);
    }

    /* ===================================================
       12. BUILD VIEWER INTERFACE
    =================================================== */

    const header = element(
      "div",
      "jcn-viewer-heading"
    );

    header.append(
      element("strong", "", "Submitted 3D Design"),

      element(
        "span",
        "jcn-readonly-label",
        "READ-ONLY"
      )
    );

    const viewport = element(
      "div",
      "jcn-designer-3d-viewport"
    );

    const toolbar = element(
      "div",
      "jcn-designer-3d-toolbar"
    );

    const variantLabel = element(
      "label",
      "jcn-viewer-variant",
      "Inspect submitted variant"
    );

    const variantSelect = element("select");

    variants.forEach((variant, index) => {

      const option = element(
        "option",
        "",
        `${variant.size} / ${variant.color} x ${variant.quantity}`
      );

      option.value = String(index);

      variantSelect.append(option);
    });

    variantLabel.append(variantSelect);

    const note = element(
      "p",
      "hint",
      "Drag to rotate and scroll to zoom. Selecting a submitted variant changes the preview only. The customer's artwork is locked."
    );

    host.replaceChildren(
      header,
      viewport,
      toolbar,
      variantLabel,
      note
    );

    /* ===================================================
       13. CREATE THREE.JS SCENE
    =================================================== */

    const scene = new THREE.Scene();

    scene.background = new THREE.Color("#aeb4bb");

    scene.add(root);

    const camera = new THREE.PerspectiveCamera(
      40,
      1,
      0.01,
      140
    );

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance"
    });

    renderer.setPixelRatio(
      Math.min(
        window.devicePixelRatio || 1,
        1.75
      )
    );

    renderer.outputColorSpace =
      THREE.SRGBColorSpace;

    renderer.toneMapping =
      THREE.ACESFilmicToneMapping;

    renderer.toneMappingExposure = 1.25;

    renderer.domElement.setAttribute(
      "aria-label",
      "Read-only submitted 3D garment"
    );

    viewport.append(renderer.domElement);

    /* ===================================================
       14. LIGHTING
    =================================================== */

    scene.add(
      new THREE.HemisphereLight(
        0xffffff,
        0x777b85,
        2.3
      )
    );

    const mainLight = new THREE.DirectionalLight(
      0xffffff,
      3.2
    );

    mainLight.position.set(4, 6, 5);

    scene.add(mainLight);

    const fillLight = new THREE.DirectionalLight(
      0xffffff,
      1.4
    );

    fillLight.position.set(-3, 3, -5);

    scene.add(fillLight);

    /* ===================================================
       15. CAMERA AND ORBIT CONTROLS
    =================================================== */

    orbit = new OrbitControls(
      camera,
      renderer.domElement
    );

    orbit.enablePan = false;

    orbit.enableDamping = false;

    orbit.enableRotate = true;

    orbit.enableZoom = true;

    orbit.minPolarAngle = Math.PI * 0.20;

    orbit.maxPolarAngle = Math.PI * 0.80;

    root.updateWorldMatrix(true, true);

    const bounds = new THREE.Box3()
      .setFromObject(garment, true);

    if (bounds.isEmpty()) {

      throw new Error(
        "Garment dimensions are unavailable."
      );
    }

    const size = bounds.getSize(
      new THREE.Vector3()
    );

    const center = bounds.getCenter(
      new THREE.Vector3()
    );

    orbit.target.copy(center);

    function render() {

      if (
        active === job &&
        !cleaned
      ) {

        renderer.render(scene, camera);
      }
    }

    function resize() {

      const width = viewport.clientWidth || 500;

      const height = viewport.clientHeight || 400;

      renderer.setSize(width, height, false);

      camera.aspect = width / height;

      camera.updateProjectionMatrix();

      render();
    }

    function view(side = "front") {

      const vertical =
        THREE.MathUtils.degToRad(camera.fov) / 2;

      const horizontal = Math.atan(
        Math.tan(vertical) * camera.aspect
      );

      const distance =
        Math.max(
          size.y / (2 * Math.tan(vertical)),
          size.x / (2 * Math.tan(horizontal))
        ) * 1.22 + size.z / 2;

      orbit.minDistance = distance * 0.45;

      orbit.maxDistance = distance * 3.5;

      camera.position.copy(center);

      camera.position.z +=
        side === "back" ? -distance : distance;

      camera.near = Math.max(
        0.001,
        distance / 1000
      );

      camera.far = distance * 20;

      camera.updateProjectionMatrix();

      orbit.update();

      render();
    }

    orbit.addEventListener("change", render);

    /* ===================================================
       16. READ-ONLY GARMENT COLOR INSPECTION
    =================================================== */

    function publishMockups(variant) {

      if (
        typeof onMockups !== 'function' ||
        active !== job ||
        cleaned
      ) {
        return;
      }

      try {

        // Separate camera preserves the interactive view.
        const previewCamera = camera.clone();

        const vertical =
          THREE.MathUtils.degToRad(
            previewCamera.fov
          ) / 2;

        const horizontal = Math.atan(
          Math.tan(vertical) *
          previewCamera.aspect
        );

        const distance = Math.max(
          size.y / (2 * Math.tan(vertical)),
          size.x / (2 * Math.tan(horizontal))
        ) * 1.22 + size.z / 2;

        previewCamera.near =
          Math.max(0.001, distance / 1000);

        previewCamera.far = distance * 20;

        previewCamera.updateProjectionMatrix();

        const mockups = {
          variant: {
            size: variant.size,
            color: variant.color
          }
        };

        for (const side of ['front','back']) {

          previewCamera.position.copy(center);

          previewCamera.position.z +=
            side === 'front'
              ? distance
              : -distance;

          previewCamera.lookAt(center);

          renderer.render(scene, previewCamera);

          mockups[side] =
            renderer.domElement.toDataURL(
              'image/png'
            );
        }

        onMockups(mockups);

      } catch (error) {

        console.warn(
          'JCN garment preview capture:',
          error.message
        );

        onMockups(null);

      } finally {

        // Restore the interactive 3D viewer.
        render();
      }
    }

    function showVariant(index) {

      const variant = variants[index];

      if (!variant) return;

      const colorName = String(
        variant.color || ""
      ).trim().toLowerCase();

      const palette = profile.colorways?.[colorName];

      const hex = profile.colorways

        ? palette?.body

        : COLOR_HEX[colorName];

      if (!hex) {

        throw new Error(
          "The submitted garment color has no verified preview mapping."
        );
      }

      for (const material of fabricMaterials) {

        material.color.set(hex);
      }

      render();

      publishMockups(variant);
    }

    variantSelect.addEventListener("change", () => {

      try {

        showVariant(
          Number(variantSelect.value)
        );

        note.textContent =
          "Preview only. Submitted garment and artwork remain unchanged.";

      } catch (error) {

        note.textContent = error.message;
      }
    });

    /* ===================================================
       17. VIEW CONTROLS ONLY
    =================================================== */

    toolbar.append(

      button("Front", () => view("front")),

      button("Back", () => view("back")),

      button("Reset View", () => view("front"))
    );

    observer = new ResizeObserver(resize);

    observer.observe(viewport);

    resize();

    showVariant(0);

    view("front");

  } catch (error) {

    job.cleanup?.();

    if (active !== job) return;

    active = null;

    host.replaceChildren(
      element(
        "p",
        "jcn-viewer-error",
        error.message ||
          "3D preview is unavailable."
      ),

      element(
        "p",
        "hint",
        "The original submitted front and back proofs remain available below."
      )
    );
  }
}

/* =========================================================
   18. PUBLIC VIEWER API

   No editing functions are exposed.
========================================================= */

window.JCNDesigner3D = Object.freeze({
  mount,
  dispose
});
