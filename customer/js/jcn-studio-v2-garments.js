// Visual garment profiles for the standalone Studio.
(() => {
  const aliases = new Map([
    ['t shirt', 'T-Shirt'], ['tshirt', 'T-Shirt'], ['tee', 'T-Shirt'],
    ['hoodie', 'Hoodie'], ['polo shirt', 'Polo Shirt'], ['polo', 'Polo Shirt'],
    ['sweatshirt', 'Sweatshirt'], ['crewneck', 'Sweatshirt']
  ]);
  const categories = Object.freeze([...new Set(aliases.values())]);
  const canonicalCategory = value => aliases.get(String(value || '').toLowerCase().replace(/[ _-]+/g, ' ').trim()) || '';
  const frontBackPrintMaterials = Object.freeze({front:'Fabric_Front_Print',back:'Fabric_Back_Print'});
  const tee = Object.freeze({
    id: 'jcn-reference-tee-v1',
    category: 'T-Shirt',
    fit: 'Reference cut · fit unverified',
    path: '../assets/models/avatar/jcn-avatar.glb',
    chart: 'reference-tee-torso-v1',
    avatar: 'bundled-static-avatar'
  });
  const oversizedTee = Object.freeze({
    id: 'jcn-oversized-tee-v1',
    category: 'T-Shirt',
    productId: 'b084ab59-9caf-49d5-ae3d-26f391464337',
    fit: 'Oversized cut · physical fit pending',
    path: '../assets/models/studio/jcn-oversized-tshirt-look-drape.glb',
    fabricFinish: 'heavy-cotton',
    ribKnitUV: true,
    chart: 'oversized-tee-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    printFinish: 'matte',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Oversized_Tee',
    printMaterials: frontBackPrintMaterials
  });
  const regularTee = Object.freeze({
    id: 'jcn-classic-regular-tee-v1',
    category: 'T-Shirt',
    productId: '05b19409-2c8c-421a-8446-6019ff531023',
    fit: 'Classic regular cut · physical fit pending',
    path: '../assets/models/studio/jcn-classic-regular-tshirt-look-drape.glb',
    fabricFinish: 'cotton-jersey',
    ribKnitUV: true,
    chart: 'classic-regular-tee-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Classic_Regular_Tee',
    printMaterials: frontBackPrintMaterials
  });
  const crewneck = Object.freeze({
    id: 'review-french-terry-crewneck',
    category: 'Sweatshirt',
    productId: null, // Pending a verified catalog UUID.
    fit: 'Relaxed cut · physical fit pending',
    path: '../assets/models/studio/jcn-crewneck-worn-drape-v1.glb',
    chart: 'crewneck-review-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    printFinish: 'matte',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_French_Terry_Crewneck',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      outline: '/customer/assets/models/studio/jcn-french-terry-crewneck-review-outline.png',
      aspect: 1.61392,
      top: 33.529,
      width: 24.441
    })
  });
  const poloProjection = Object.freeze({aspect: 1.04576, top: 38.024, width: 37.915});
  const plainPolo = Object.freeze({
    id: 'review-plain-pique-polo',
    category: 'Polo Shirt',
    productId: null, // Pending a verified catalog UUID.
    fit: 'Classic cut · physical fit pending',
    path: '../assets/models/studio/jcn-plain-polo-worn-drape-v1.glb',
    chart: 'plain-pique-polo-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Pique_Polo',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      ...poloProjection,
      outline: '/customer/assets/models/studio/jcn-plain-pique-polo-review-outline.png'
    })
  });
  const tippedPolo = Object.freeze({
    id: 'review-tipped-pique-polo',
    category: 'Polo Shirt',
    productId: null, // Pending a verified catalog UUID and its approved trim colorways.
    fit: 'Classic cut · physical fit pending',
    path: '../assets/models/studio/jcn-tipped-polo-worn-drape-v1.glb',
    chart: 'tipped-pique-polo-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Pique_Polo',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      ...poloProjection,
      outline: '/customer/assets/models/studio/jcn-tipped-pique-polo-review-outline.png'
    })
  });
  const hoodie = Object.freeze({
    id: 'jcn-fleece-hoodie-v1',
    category: 'Hoodie',
    productId: 'a1c40a12-0387-427e-850d-fa9d4c968a72',
    fit: 'Relaxed pullover cut - physical fit pending',
    path: '../assets/models/studio/jcn-hoodie-worn-drape-v1.glb',
    chart: 'hoodie-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    printFinish: 'matte',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Fleece_Hoodie',
    printMaterials: frontBackPrintMaterials
  });

  // Synthetic staging test assignments.
  const stagingProfiles = [
    Object.freeze({
      ...hoodie,
      id: 'jcn-staging-hoodie-v1',
      productId: 'a1c40a12-0387-427e-850d-fa9d4c968a72'
    }),
    Object.freeze({
      ...crewneck,
      id: 'jcn-staging-crewneck-v1',
      productId: '7e9bdf92-a9e0-4232-b7f7-93bca33de3c1'
    }),
    Object.freeze({
      ...plainPolo,
      id: 'jcn-staging-plain-polo-v1',
      productId: 'd5000000-0000-4000-8000-000000000001'
    }),
    Object.freeze({
      ...tippedPolo,
      id: 'jcn-staging-tipped-polo-v1',
      productId: 'fe307f6f-01ca-46ad-a7a1-5e942c9ad391'
    })
  ];


  // Production garment recovery profiles.
  // Catalog activation remains controlled by the database.
  const productionProfiles = [
    Object.freeze({
      ...crewneck,
      id: 'jcn-crewneck-v1',
      productId: '7e9bdf92-a9e0-4232-b7f7-93bca33de3c1'
    }),
    Object.freeze({
      ...tippedPolo,
      id: 'jcn-tipped-polo-black-v1',
      productId: 'e0f42588-eb7d-4e72-85cf-ead43a9ec65a'
    }),
    Object.freeze({
      ...tippedPolo,
      id: 'jcn-tipped-polo-white-v1',
      productId: 'fe307f6f-01ca-46ad-a7a1-5e942c9ad391'
    })
  ];

  const models = new Map([...productionProfiles, ...stagingProfiles, tee, oversizedTee, regularTee, crewneck, plainPolo, tippedPolo, hoodie].map(model => [model.id, model]));
  function resolve(id, category, productId) {
    const model = models.get(id);
    return model && model.category === canonicalCategory(category)
      && (model === tee || model.productId === String(productId).toLowerCase()) ? model : null;
  }
  function readProductAssignments(value) {
    const assignments = new Map();
    for (const entry of String(value || '').split(',')) {
      const [product, model, ...rest] = entry.split('=').map(part => part.trim());
      if (!rest.length && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(product)
        && resolve(model, models.get(model)?.category, product)) {
        assignments.set(product.toLowerCase(), model);
      }
    }
    return assignments;
  }
  function forProduct(assignments, id, category) {
    return resolve(assignments.get(String(id).toLowerCase()), category, id);
  }
  function canTransferArtwork(from, to) {
    return Boolean(from && to && from.category === to.category
      && (from.chart === to.chart || (from.artworkLayout && from.artworkLayout === to.artworkLayout)));
  }
  const registry = Object.freeze({ categories, canonicalCategory, resolve, forProduct, readProductAssignments, canTransferArtwork });
  if (typeof module === 'object' && module.exports) {
    // The local reviewer can read this profile without making it catalog-assignable.
    module.exports = Object.freeze({...registry, crewneckReviewProfile: crewneck});
  }
  else window.JCNStudioGarments = registry;
})();
