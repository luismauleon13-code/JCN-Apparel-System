// Production measurements are scoped to a verified product, chart, variant and print zone.
(() => {
  const artwork = typeof module === 'object' && module.exports
    ? require('./jcn-studio-v2-artwork') : window.JCNStudioArtwork;
  const approvedMeasurements = Object.freeze([]);
  const pendingMeasurement = 'Pending measurement confirmation';
  const warningText = Object.freeze({
    unsupported_zone: 'No mapped print zone for this garment.',
    outside_print_area: 'Artwork extends outside the print area.',
    measurements_pending: pendingMeasurement,
    placement_pending: 'Placement calibration is pending.',
    image_pixels_unavailable: 'Image resolution is unavailable. Upload the original again.',
    dpi_requirement_pending: 'The print process resolution requirement is pending.',
    below_minimum_dpi: 'Image resolution is below the approved print minimum.'
  });

  const positive = value => Number.isFinite(value) && value > 0;
  const hasMeasurement = record => record.status === 'verified' && typeof record.source === 'string' &&
    record.source.trim() && positive(record.widthCm) && positive(record.heightCm);
  const hasPlacement = placement => typeof placement?.landmark === 'string' && placement.landmark.trim() &&
    Number.isFinite(placement.xCm) && Number.isFinite(placement.yCm);

  function measurementsFor(product, variant, side, records) {
    const matches = records.filter(record => hasMeasurement(record) && record.productId === product.id &&
      record.modelId === product.model.id && record.chart === product.model.chart && record.side === side &&
      Array.isArray(record.sizes) && record.sizes.includes(variant.size) &&
      Array.isArray(record.colors) && record.colors.includes(variant.color));
    return matches.length === 1 ? matches[0] : null;
  }

  function previewArtwork(context, layers) {
    return Object.fromEntries(Object.entries(layers).map(([side, entries]) => [side, entries
      .filter(layer => !layer.hidden && artwork.transform(layer).opacity > 0)
      .map(layer => {
        const pixels = layer.kind === 'image' && Number.isInteger(layer.sourcePixels?.width) &&
          Number.isInteger(layer.sourcePixels?.height) && positive(layer.sourcePixels.width) &&
          positive(layer.sourcePixels.height) ? layer.sourcePixels : null;
        const footprint = artwork.footprint(context, layer, pixels);
        const cropped = pixels && layer.crop ? artwork.imageBounds(pixels,layer)?.source : null;
        return { id: layer.id, name: layer.name, kind: layer.kind, pixels, cropped, footprint,
          outside: artwork.crossesPrintArea(footprint) };
      })
      .filter(item => item.footprint || item.kind === 'image')]));
  }

  function describeArtwork(item, measurement) {
    const box = item.footprint;
    const warnings = [];
    let dimensionsCm = null;
    let placementCm = null;
    let artworkDpi = null;
    if (item.outside) warnings.push('outside_print_area');
    if (item.kind === 'image' && !item.pixels) warnings.push('image_pixels_unavailable');

    if (box && measurement) {
      const { widthCm, heightCm, placement, minDpi } = measurement;
      // A non-square calibrated chart scales the two rotated artwork axes differently.
      dimensionsCm = {
        width: box.width / 100 * Math.hypot(widthCm * box.cos, heightCm * box.sin),
        height: box.height / 100 * Math.hypot(widthCm * box.sin, heightCm * box.cos)
      };
      if (hasPlacement(placement)) {
        placementCm = {
          landmark: placement.landmark,
          x: placement.xCm + widthCm * box.x / 100,
          y: placement.yCm + heightCm * box.y / 100
        };
      }
      if (item.pixels) {
        const cropped = item.cropped ?? item.pixels;
        const widthDpi = cropped.width * 2.54 / dimensionsCm.width;
        const heightDpi = cropped.height * 2.54 / dimensionsCm.height;
        artworkDpi = { width: widthDpi, height: heightDpi, effective: Math.min(widthDpi, heightDpi) };
        if (!positive(minDpi)) warnings.push('dpi_requirement_pending');
        else if (artworkDpi.effective < minDpi) warnings.push('below_minimum_dpi');
      }
    }

    return { id: item.id, name: item.name, kind: item.kind, sourcePixels: item.pixels,
      dimensionsCm, placementCm, artworkDpi, warnings };
  }

  function specification(product, variants, preview, records = approvedMeasurements) {
    const model = product.model;
    const specifications = variants.map(variant => ({
      size: variant.size, color: variant.color, quantity: variant.quantity ?? null,
      zones: Object.entries(preview).map(([side, items]) => {
        const supported = Boolean((model?.printMaterials && Object.hasOwn(model.printMaterials, side)) ||
          (model?.chart === 'reference-tee-torso-v1' && ['front', 'back'].includes(side)));
        const measurement = supported ? measurementsFor(product, variant, side, records) : null;
        const warnings = [];
        if (!supported) warnings.push('unsupported_zone');
        else if (!measurement) warnings.push('measurements_pending');
        else if (!hasPlacement(measurement.placement)) warnings.push('placement_pending');
        const areaCm = measurement ? { width: measurement.widthCm, height: measurement.heightCm } : null;
        return { side, supported, areaCm, measurementSource: measurement?.source ?? null,
          minimumDpi: positive(measurement?.minDpi) ? measurement.minDpi : null,
          artwork: items.map(item => describeArtwork(item, measurement)), warnings };
      })
    }));
    const activeZones = specifications.flatMap(variant => variant.zones).filter(zone => zone.artwork.length);
    const warnings = activeZones.flatMap(zone => [...zone.warnings, ...zone.artwork.flatMap(item => item.warnings)]);
    const blockingWarnings = ['outside_print_area', 'unsupported_zone', 'image_pixels_unavailable', 'below_minimum_dpi'];
    let status = 'pending_production_review';
    if (!activeZones.length) status = 'no_artwork';
    else if (warnings.some(code => blockingWarnings.includes(code))) status = 'blocked';
    else if (warnings.includes('measurements_pending') || warnings.includes('placement_pending')) status = 'pending_measurements';
    else if (warnings.includes('dpi_requirement_pending')) status = 'pending_requirements';

    return { garment: { id: product.id, name: product.name, category: product.category,
      modelId: model?.id ?? null, chart: model?.chart ?? null }, variants: specifications,
      status, productionReady: false };
  }

  const printSpec = Object.freeze({ pendingMeasurement, warningText, previewArtwork, specification });
  if (typeof module === 'object' && module.exports) module.exports = printSpec;
  else window.JCNStudioPrintSpec = printSpec;
})();
