// Image-space quality checks and projected measurements for the Studio camera.
(() => {
  const frame = Object.freeze({ left: 0.1, right: 0.9, top: 0.05, bottom: 0.95 });
  const confidence = 0.55;
  const maxFrameGapMs = 750;
  const minimumCaptureSamples = 5;
  const countdownMs = 3000;
  const upperSides = [[11, 23, 13], [12, 24, 14]];
  const fullSides = [[11, 23, 25, 27, 29, 31], [12, 24, 26, 28, 30, 32]];
  const finite = point => Number.isFinite(point?.x) && Number.isFinite(point?.y);
  const reliability = point => Math.min(point.visibility ?? 0, point.presence ?? 1);
  const visible = point => finite(point) && reliability(point) >= confidence;
  const inside = point => point.x >= frame.left && point.x <= frame.right && point.y >= frame.top && point.y <= frame.bottom;
  const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const distance = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const blocked = (reason, track = null) => ({ ok: false, reason, track });

  function lightProblem(pixels) {
    if (!pixels?.length) return 'waiting';
    let dark = 0, bright = 0, total = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const light = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      total += light;
      if (light < 28) dark++;
      if (light > 244) bright++;
    }
    const count = pixels.length / 4;
    if (total / count < 36 || dark / count > 0.72) return 'dark';
    if (total / count > 230 || bright / count > 0.72) return 'bright';
    return null;
  }

  function assess(people, width, height, view, lighting, mode = 'upper', preferredSide) {
    if (people?.length > 1) return blocked('multiple');
    if (lighting) return blocked(lighting);
    const points = people?.[0];
    if (!points || width <= 0 || height <= 0) return blocked('missing');
    if (![11, 12, 23, 24].every(id => finite(points[id])) || !upperSides.some(([shoulder, hip]) =>
      visible(points[shoulder]) && visible(points[hip]))) return blocked('visibility');

    const aspect = width / height;
    const shoulders = midpoint(points[11], points[12]);
    const hips = midpoint(points[23], points[24]);
    const torsoHeight = hips.y - shoulders.y;
    if (torsoHeight <= 0) return blocked('upright');
    const track = { x: (hips.x - 0.5) * aspect, y: hips.y, height: torsoHeight, aspect };
    const reject = reason => blocked(reason, track);
    const front = view === 'front';
    const full = mode === 'full';
    const sides = (full ? fullSides : upperSides).filter(ids => ids.every(id => visible(points[id])));
    const faceVisible = front ? [2, 5].every(id => visible(points[id])) : [2, 5, 7, 8].some(id => visible(points[id]));
    if (!visible(points[0]) || !faceVisible || sides.length < (front ? 2 : 1)) return reject('visibility');
    if (!front && sides.length > 1) {
      // Keep the near side stable as visibility fluctuates during a side hold.
      const score = ids => Math.min(...ids.map(id => reliability(points[id])));
      const reliable = sides.find(ids => ids[0] === preferredSide) ?? sides.reduce((a, b) => score(b) > score(a) ? b : a);
      sides.splice(0, sides.length, reliable);
    }

    const usable = [0, ...sides.flat()].map(id => points[id]);
    const noseY = points[0].y;
    // Estimate headroom from the nose-to-shoulder gap. The pose model has no crown point.
    const headroom = full ? 0.105 : frame.top + (shoulders.y - noseY) * 0.4;
    if (!usable.every(inside) || !inside(hips) || noseY < headroom) return reject('framing');
    const footY = full ? Math.max(...sides.flatMap(ids => ids.slice(-2).map(id => points[id].y))) : null;
    const [nearShoulder, nearHip] = sides[0].map(id => points[id]);
    const span = (full ? footY : front ? hips.y : nearHip.y) - noseY;
    if (span < (full ? 0.48 : 0.44)) return reject('closer');
    const shoulderSpan = distance(points[11], points[12], aspect);
    const hipSpan = distance(points[23], points[24], aspect);
    if (torsoHeight < span * (full ? 0.19 : 0.45) || Math.abs(shoulders.x - hips.x) * aspect > torsoHeight * 0.4) {
      return reject('upright');
    }
    for (const [shoulderId, hipId, jointId, ankleId] of sides) {
      const joint = points[jointId];
      if (full) {
        const hip = points[hipId], ankle = points[ankleId];
        if (hip.y >= joint.y || joint.y >= ankle.y || Math.abs(hip.x - ankle.x) * aspect > torsoHeight * 0.85) return reject('upright');
      } else if (joint.y - points[shoulderId].y < torsoHeight * 0.15) return reject('arms');
    }
    const shoulderRatio = Math.abs(points[11].x - points[12].x) * aspect / torsoHeight;
    const hipRatio = Math.abs(points[23].x - points[24].x) * aspect / torsoHeight;
    if (front ? shoulderRatio < 0.48 || hipRatio < 0.24 : shoulderRatio > 0.36 || hipRatio > 0.32) return reject(view);
    if (front) {
      const eyeMid = midpoint(points[2], points[5]);
      const eyeSpan = Math.abs(points[2].x - points[5].x);
      if (Math.abs(points[0].x - eyeMid.x) > eyeSpan * 0.65) return reject('head');
      if (Math.abs(points[11].y - points[12].y) > torsoHeight * 0.22 ||
          Math.abs(points[23].y - points[24].y) > torsoHeight * 0.22) return reject('level');
    }

    const anchor = usable.flatMap(point => [point.x * aspect, point.y]);
    return { ok: true, mode, track, anchor, trackedSide: sides[0][0], shoulderSpan, hipSpan,
      torsoSpan: front ? distance(shoulders, hips, aspect) : distance(nearShoulder, nearHip, aspect), noseY, footY, span };
  }

  function sameFraming(front, current) {
    return current.aspect === front.aspect && Math.abs(current.x - front.x) <= front.height * 0.55 &&
      Math.abs(current.y - front.y) <= front.height * 0.40 && current.height >= front.height * 0.68 && current.height <= front.height * 1.47;
  }

  function advanceCapture(hold, sample, now) {

    const empty = {
      hold: null,
      seconds: null,
      captured: false
    };

    if (!sample?.ok ||
        !Number.isFinite(now) ||
        !Array.isArray(sample.anchor) ||
        !sample.anchor.length ||
        !sample.anchor.every(Number.isFinite)) {
      return empty;
    }

    const moved = Boolean(hold && (
      hold.trackedSide !== sample.trackedSide ||
      hold.mode !== sample.mode ||
      hold.anchor.length !== sample.anchor.length ||
      hold.anchor.some(
        (value,i) => Math.abs(value-sample.anchor[i]) > 0.025
      )
    ));

    const interrupted = Boolean(hold && (
      now <= hold.last ||
      now - hold.last > maxFrameGapMs
    ));

    const stable = !hold || moved || interrupted
      ? {
          since:now,
          anchor:[...sample.anchor],
          mode:sample.mode,
          trackedSide:sample.trackedSide,
          observations:[]
        }
      : hold;

    const elapsed = now-stable.since;

    const observations = [
      ...(stable.observations || []),
      sample
    ].slice(-48);

    const captured =
      elapsed >= countdownMs &&
      observations.length >= minimumCaptureSamples;

    return {
      hold:{
        ...stable,
        last:now,
        observations
      },

      seconds:captured
        ? 0
        : Math.max(
            1,
            Math.ceil((countdownMs-elapsed)/1000)
          ),

      captured,
      moved:moved || interrupted
    };
  }

  function continuity(front, sample, now, lastTrackedAt) {
    if (!front) return {keep:true, trackedAt:now};
    if (sample.reason === 'multiple') return {keep:false, reason:'multiple'};
    // Turning in place is allowed; losing the subject or changing distance is not.
    if (now - lastTrackedAt > 3500 || (sample.track && !sameFraming(front.track, sample.track))) {
      return {keep:false, reason:'tracking'};
    }
    return {keep:true, trackedAt:sample.track ? now : lastTrackedAt};
  }

  function summarizeCapture(observations) {
    const summary = { ...observations.at(-1) };
    for (const key of ['shoulderSpan', 'hipSpan', 'torsoSpan', 'span']) {
      const values = observations.map(sample => sample[key]).sort((a, b) => a - b);
      const middle = Math.floor(values.length / 2);
      summary[key] = (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2;
    }
    return summary;
  }

  function compareViews(front, side) {
    const frontTorso = front.torsoSpan / front.span;
    const sideTorso = side.torsoSpan / side.span;
    // Compare normalized projections as a capture-quality check, with no physical scale.
    return { front: Math.round(frontTorso * 100), side: Math.round(sideTorso * 100),
      agrees: front.mode === side.mode && Math.abs(frontTorso - sideTorso) <= 0.10 };
  }

  function proportions(front) {
    return { shoulder: Math.round(100 * front.shoulderSpan / front.span),
      torso: Math.round(100 * front.torsoSpan / front.span), hip: Math.round(100 * front.hipSpan / front.shoulderSpan) };
  }

  function estimateScale(front, { heightCm, crown, sole, confirmed }) {
    if (front?.ok && front.mode !== 'full') return { reason: 'full' };
    if (!Number.isFinite(heightCm) || heightCm < 90 || heightCm > 250) return { reason: 'height' };
    if (!confirmed) return { reason: 'confirm' };
    if (!front?.ok || !Number.isFinite(crown) || !Number.isFinite(sole) || crown < 0 || sole > 1) return { reason: 'markers' };
    const reference = sole - crown;
    const headGap = front.noseY - crown;
    if (reference < 0.48 || headGap < 0.008 || headGap > front.span * 0.22 || Math.abs(front.footY - sole) > front.span * 0.075) {
      return { reason: 'markers' };
    }
    const cmPerFrameHeight = heightCm / reference;
    return { shoulderCm: Math.round(front.shoulderSpan * cmPerFrameHeight), torsoCm: Math.round(front.torsoSpan * cmPerFrameHeight) };
  }

  const measurements = Object.freeze({ lightProblem, assess, sameFraming, advanceCapture, summarizeCapture,
    compareViews, proportions, estimateScale, continuity });
  if (typeof module === 'object' && module.exports) module.exports = measurements;
  else window.JCNBodyFitMeasurements = measurements;
})();
