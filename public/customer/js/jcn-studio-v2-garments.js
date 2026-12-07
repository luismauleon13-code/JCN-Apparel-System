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
    path: '/assets/source/studio/crewneck-review/jcn-french-terry-crewneck-review.glb',
    chart: 'crewneck-review-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    printFinish: 'matte',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_French_Terry_Crewneck',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      outline: '/assets/source/studio/crewneck-review/jcn-french-terry-crewneck-review-outline.png',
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
    path: '/assets/source/studio/polo-review/jcn-plain-pique-polo-review.glb',
    chart: 'plain-pique-polo-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Pique_Polo',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      ...poloProjection,
      outline: '/assets/source/studio/polo-review/jcn-plain-pique-polo-review-outline.png'
    })
  });
  const tippedPolo = Object.freeze({
    id: 'review-tipped-pique-polo',
    category: 'Polo Shirt',
    productId: null, // Pending a verified catalog UUID and its approved trim colorways.
    fit: 'Classic cut · physical fit pending',
    path: '/assets/source/studio/polo-review/jcn-tipped-pique-polo-review.glb',
    chart: 'tipped-pique-polo-front-back-v1',
    artworkLayout: 'front-back-square-v1',
    avatar: 'bundled-static-avatar',
    garmentNode: 'JCN_Pique_Polo',
    printMaterials: frontBackPrintMaterials,
    editorProjection: Object.freeze({
      ...poloProjection,
      outline: '/assets/source/studio/polo-review/jcn-tipped-pique-polo-review-outline.png'
    })
  });
  const models = new Map([tee, oversizedTee, regularTee, crewneck, plainPolo, tippedPolo].map(model => [model.id, model]));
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
