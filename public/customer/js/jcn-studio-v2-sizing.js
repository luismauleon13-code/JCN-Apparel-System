// The catalog stores flat garment dimensions in inches. Manual input is in cm.
(() => {
  const cmPerInch = 2.54;
  const easeCm = {Slim:6, Regular:10, Relaxed:16};
  const millimeters = cm => Math.round(cm * 10);
  const hasDimension = value => Number.isFinite(value) && value > 0;
  function estimate(chart, {shirtWidth, chest, garmentLength}, preference) {
    const targetCm = shirtWidth > 0 ? shirtWidth : chest > 0 ? (chest + (easeCm[preference] ?? easeCm.Regular)) / 2 : null;
    if (!targetCm || !Number.isFinite(targetCm)) return {reason:'measurement'};
    const measured = chart.filter(row=>row.size && hasDimension(row.width))
      .sort((a,b)=>a.width-b.width);
    if (!measured.length) return {reason:'chart'};
    // Inputs are recorded to the nearest millimeter.
    const widthMatches = measured.filter(row=>millimeters(row.width * cmPerInch) >= millimeters(targetCm));
    if (!widthMatches.length) return {reason:'range'};
    const withLength = hasDimension(garmentLength);
    const candidates = withLength ? widthMatches.filter(row=>hasDimension(row.length)) : widthMatches;
    if (!candidates.length) return {reason:'length-chart'};
    const match = candidates.find(row=>!withLength || millimeters(row.length * cmPerInch) >= millimeters(garmentLength));
    if (!match) return {reason:'length-range'};
    return {size:match.size, available:match.qty>0, widthCm:match.width*cmPerInch, targetCm,
      method:shirtWidth>0?'flat width':'chest and fit preference', ...(withLength ? {lengthCm:match.length*cmPerInch} : {})};
  }
  // A future calibrated provider must supply an actual circumference, not pose spans.
  // This is a sizing input contract, never a checkout or measurement authorization.
  function estimateScan(chart, evidence, {productId, scanId, preference, now = Date.now()} = {}) {
    if (!evidence) return {reason:'calibration'};
    if (evidence.productId !== productId || !scanId || evidence.scanId !== scanId ||
        !Number.isFinite(evidence.expiresAt) || evidence.expiresAt <= now) return {reason:'stale'};
    if (evidence.calibration?.status !== 'verified' || typeof evidence.calibration.source !== 'string' || !evidence.calibration.source.trim() ||
        evidence.measurement?.status !== 'verified' || evidence.measurement.kind !== 'chest-circumference' ||
        evidence.measurement.unit !== 'cm' || typeof evidence.measurement.source !== 'string' || !evidence.measurement.source.trim() ||
        !Number.isFinite(evidence.measurement.value) || evidence.measurement.value < 50 || evidence.measurement.value > 180) {
      return {reason:'measurement-evidence'};
    }
    return estimate(chart, {chest:evidence.measurement.value}, preference);
  }
  function estimateAssisted(
    chart,
    {pairValid,measuredChest,preference}={}
  ) {
    if(pairValid!==true){
      return {reason:"scan-quality"};
    }

    if(!Number.isFinite(measuredChest) ||
        measuredChest<50 ||
        measuredChest>180){
      return {reason:"measurement"};
    }

    if(!Array.isArray(chart)){
      return {reason:"chart"};
    }

    return estimate(
      chart,
      {chest:measuredChest},
      preference
    );
  }

  const sizing = Object.freeze({
    estimate,
    estimateScan,
    estimateAssisted
  });
  if (typeof module==='object' && module.exports) module.exports=sizing;
  else window.JCNStudioSizing=sizing;
})();
