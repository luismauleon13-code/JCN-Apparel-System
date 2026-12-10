const $ = id => document.getElementById(id);
const dialog = $('bodyfitPanel');

async function poseModel() {
  const { FilesetResolver, PoseLandmarker } = await import('../assets/mediapipe/vision_bundle.mjs');
  const wasm = new URL('../assets/mediapipe/wasm', import.meta.url).href;
  const modelAssetPath = new URL('../assets/mediapipe/pose_landmarker_lite_float16_v1.task', import.meta.url).href;
  return PoseLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(wasm), {
    baseOptions: { modelAssetPath, delegate: 'CPU' }, runningMode: 'VIDEO', numPoses: 2
  });
}

if (dialog) initializeCamera();

function initializeCamera() {
  const measure = window.JCNBodyFitMeasurements;
  const cameraStage = $('cameraStage');
  const video = $('bodyFitVideo');
  const view = $('bodyFitView');
  const frame = $('bodyFitFrame');
  const overlay = $('bodyFitLandmarks');
  const guide = $('bodyFitGuide');
  const modes = $('bodyFitScanModes');
  const fullMode = $('bodyFitModeFull');
  const still = $('bodyFitStill');
  const countdown = $('bodyFitCountdown');
  const start = $('bodyFitStart');
  const cancel = $('bodyFitCancel');
  const retakeFront = $('bodyFitRetakeFront');
  const retakeSide = $('bodyFitRetakeSide');
  const status = $('bodyFitScanStatus');
  const privacy = $('bodyFitPrivacy');
  const instructions = $('bodyFitPosition');
  const results = $('bodyFitResults');
  const accept = $('bodyFitAccept');
  const acceptedNotice = $('bodyFitScanAccepted');

  const assistedFields = document.createElement('div');

  assistedFields.className = 'manual-fields';

  assistedFields.style.margin = '16px 0';

  assistedFields.innerHTML =
    '<label>Measured chest circumference (cm)' +
    '<input id="bodyFitMeasuredChest" type="number" ' +
    'min="50" max="180" step="0.1" ' +
    'inputmode="decimal" placeholder="e.g. 96"></label>' +

    '<label>Fit preference' +
    '<select id="bodyFitScanPreference">' +
    '<option>Regular</option>' +
    '<option>Slim</option>' +
    '<option>Relaxed</option>' +
    '</select></label>' +

    '<p class="muted" style="grid-column:1/-1;">' +
    'Measure around the fullest part of your chest using a level tape. ' +
    'The camera checks your pose; it does not measure circumference.' +
    '</p>';

  // Keep the next action at the top of the completed scan, above optional details.
  $('bodyFitPairStatus').after(assistedFields, accept);
  const sizingStatus = document.createElement('p');
  sizingStatus.id = 'bodyFitSizingStatus';
  sizingStatus.className = 'jcn-scan-status';
  sizingStatus.setAttribute('role', 'status');
  sizingStatus.setAttribute('aria-live', 'polite');
  accept.after(sizingStatus);
  const sizingMessage = message => { sizingStatus.textContent = message; };
  function renderScanRecommendation(input = {}) {
    try {
      const result = window.JCNStudioBodyFit?.reviewScan({front, side, comparison, ...input});
      const panel = $('bodyFitRecommendation');
      if (panel?.parentElement === results) sizingStatus.after(panel);
      if (!result) {
        sizingMessage('Size recommendation is unavailable. Use manual measurements or reopen BodyFit.');
        return null;
      }
      return result;
    } catch {
      sizingMessage('Size recommendation could not be calculated. Use manual measurements or reopen BodyFit.');
      return null;
    }
  }

  const measuredChest =
    assistedFields.querySelector('#bodyFitMeasuredChest');

  const scanPreference =
    assistedFields.querySelector('#bodyFitScanPreference');
  const manual = $('bodyFitManual');
  const scale = $('bodyFitScale');
  const scaleForm = $('bodyFitScaleForm');
  const scaleStatus = $('bodyFitScaleStatus');
  const scaleConfirm = $('bodyFitScaleConfirm');
  const crown = $('bodyFitCrown'), sole = $('bodyFitSole');
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 24;
  sampleCanvas.height = 36;
  const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const overlayContext = overlay.getContext('2d');
  const guideContext = guide.getContext('2d');
  const observesVideoFrames = typeof video.requestVideoFrameCallback === 'function';
  let revision = 0, scheduled, videoCallback, stream, detector, front, side, comparison, calibrationFrame;
  let phase = 'idle';
  let hold = null, lastSample = 0, lastFrameAt = 0, lastVideoFrame = 0, lastTrackedAt = 0;
  let presentedFrames = 0, detectionFailures = 0;
  const scanMode = () => fullMode.checked ? 'full' : 'upper';
  const instructionsByMode = {
    upper: {
      front: 'Set the camera level around chest height. Face it and fit the top of your head through your hips inside the guide. Relax your arms so both elbows are visible.',
      side: 'Turn your body and head 90° to either side. Stay in the same spot with your nearest elbow and hip visible.',
      visibility: 'Keep your head, shoulders, elbows, and hips visible.',
      framing: 'Fit your head through your hips inside the guide.',
      closer: 'Move closer so your upper body fills more of the guide.'
    },
    full: {
      front: 'Set the camera upright and level at about mid-body height. Face it in even light with your head and both feet visible.',
      side: 'Turn your whole body 90° to either side. Keep your feet on the same spot and hold still.',
      visibility: 'Keep your head, shoulders, hips, knees, and feet clearly visible.',
      framing: 'Step back or adjust the camera so your head and both feet fit inside the guide.',
      closer: 'Move a little closer while keeping your head and feet in the guide.'
    }
  };
  const quality = {
    waiting: 'Waiting for a live frame.', dark: 'Add light in front of you and move away from backlighting.',
    bright: 'Reduce glare or move into even light.', multiple: 'Keep one person in the frame.',
    missing: 'Body landmarks are unavailable. Step into the guide in even light.',
    arms: 'Relax your upper arms down so your elbows are visible.',
    upright: 'Stand upright with your feet under you and look straight ahead.',
    head: 'Look directly at the camera for the front capture.',
    level: 'Level the camera and keep your shoulders and hips square.',
    front: 'Face the camera directly for the front capture.', side: 'Turn your whole body sideways for the side capture.'
  };
  // These outlines guide positioning before the model finds a pose.
  const silhouettes = {
    front: new Path2D('M50 7 C40 7 34 13 34 22 C34 29 38 34 44 37 L44 40 L27 43 Q20 45 19 55 L12 78 Q12 83 18 84 L26 68 L29 90 Q50 95 71 90 L74 68 L82 84 Q88 83 88 78 L81 55 Q80 45 73 43 L56 40 L56 37 C62 34 66 29 66 22 C66 13 60 7 50 7 Z'),
    side: new Path2D('M54 7 C44 7 37 12 35 19 L33 24 L27 28 L33 31 Q34 36 44 36 L46 43 C37 49 36 61 38 70 L35 89 Q52 95 67 90 Q66 76 64 68 Q69 54 60 43 L58 36 Q67 31 68 22 C68 13 63 7 54 7 Z')
  };
  const upperBones = [[7, 2], [2, 0], [0, 5], [5, 8], [11, 12], [11, 13], [12, 14], [13, 15], [14, 16],
    [23, 24], [11, 23], [12, 24]];
  const legBones = [[23, 25], [24, 26], [25, 27], [26, 28]];

  const say = message => { if (status.textContent !== message) status.textContent = message; };
  const showCountdown = seconds => {
    countdown.hidden = seconds == null || seconds < 1;
    countdown.textContent = countdown.hidden ? '' : String(seconds);
  };

  function sync() {
    const active = phase === 'opening' || phase === 'scanning';
    cameraStage.dataset.scanMode = scanMode();
    view.hidden = !active;
    modes.hidden = active;
    results.hidden = phase !== 'complete';
    sizingStatus.hidden = phase !== 'complete';
    if (phase !== 'complete') sizingMessage('');

    assistedFields.hidden =
      phase !== 'complete' || !comparison?.agrees;
    accept.hidden = phase !== 'complete' || !comparison?.agrees;
    scale.hidden = scanMode() !== 'full';
    start.hidden = active || phase === 'complete';
    start.textContent = front ? 'Start side scan' : 'Start scan';
    cancel.hidden = !active;
    retakeFront.hidden = !front || phase === 'opening';
    retakeSide.hidden = !side;
    privacy.textContent = phase === 'scanning' ? 'Camera on. Video stays in this tab and audio is off.'
      : phase === 'complete' ? 'Camera off. Scan data clears when you leave BodyFit.'
        : 'Select Start scan and allow camera access to begin. Video stays in this tab. Audio is off.';
    const framing = instructionsByMode[scanMode()];
    instructions.textContent = side ? 'Review your measurements or retake either view.' : front ? framing.side
      : phase === 'scanning' && scanMode() === 'upper'
        ? 'Face the camera with your head through your hips in the guide. Keep both elbows visible.' : framing.front;
    for (const [step, name, done, current] of [[$('bodyFitFrontStep'), 'Front', front, !front], [$('bodyFitSideStep'), 'Side', side, front && !side]]) {
      step.textContent = `${name} ${done ? 'captured' : 'view'}`;
      step.toggleAttribute('data-complete', Boolean(done));
      if (current) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }

  function release() {
    revision++;
    cancelAnimationFrame(scheduled);
    if (videoCallback != null) video.cancelVideoFrameCallback?.(videoCallback);
    videoCallback = null;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    try { detector?.close(); } catch { /* Clear the preview even if the model has already failed. */ }
    detector = null;
    hold = null;
    presentedFrames = 0;
    lastVideoFrame = 0;
    detectionFailures = 0;
    lastSample = 0;
    showCountdown(null);
    overlay.width = 1;
    overlay.height = 1;
    guide.width = 1;
    guide.height = 1;
    view.dataset.quality = 'aligning';
    sampleContext?.clearRect(0, 0, sampleCanvas.width, sampleCanvas.height);
  }

  function clearFront() {

    measuredChest.value = '';

    front = null;
    calibrationFrame = null;
    still.width = 1;
    still.height = 1;
    scale.open = false;
    scaleForm.reset();
    scaleStatus.textContent = '';
  }

  function reset(message = 'BodyFit captures after a three-second hold, once your pose is stable.') {
    window.JCNStudioBodyFit?.clearScan();
    release();
    clearFront();
    side = null;
    comparison = null;
    acceptedNotice.hidden = true;
    phase = 'idle';
    sync();
    say(message);
  }

  function interrupt(message) {
    if (phase === 'scanning') {
      reset(message);
      return;
    }
    release();
    phase = 'idle';
    sync();
    say(message);
  }

  function draw(points) {
    const width = video.videoWidth, height = video.videoHeight;
    if (overlay.width !== width || overlay.height !== height) {
      overlay.width = width;
      overlay.height = height;
      frame.style.setProperty('--scan-aspect', width / height);
      hold = null;
    }
    const target = front ? 'side' : 'front';
    if (scanMode() === 'upper' && (guide.width !== width || guide.height !== height || guide.dataset.target !== target)) {
      guide.width = width;
      guide.height = height;
      guide.dataset.target = target;
      const silhouetteWidth = Math.min(width * 0.84, height * 0.74);
      guideContext.save();
      guideContext.translate((width - silhouetteWidth) / 2, 0);
      guideContext.scale(silhouetteWidth / 100, height / 100);
      guideContext.fillStyle = '#e8c97829';
      guideContext.strokeStyle = '#f3d487';
      guideContext.lineWidth = 0.55;
      guideContext.setLineDash([1.3, 0.9]);
      guideContext.fill(silhouettes[target]);
      guideContext.stroke(silhouettes[target]);
      guideContext.restore();
    }
    overlayContext.clearRect(0, 0, width, height);
    if (!points) return;
    overlayContext.strokeStyle = '#ffe2a4';
    overlayContext.lineWidth = Math.max(2, width / 340);
    overlayContext.beginPath();
    const bones = scanMode() === 'full' ? [...upperBones, ...legBones] : upperBones;
    for (const [a, b] of bones) {
      if ((points[a]?.visibility ?? 0) < 0.45 || (points[b]?.visibility ?? 0) < 0.45) continue;
      overlayContext.moveTo(points[a].x * width, points[a].y * height);
      overlayContext.lineTo(points[b].x * width, points[b].y * height);
    }
    overlayContext.stroke();
  }

  function showLines() {
    $('bodyFitCrownLine').style.top = Number(crown.value) / 10 + '%';
    $('bodyFitSoleLine').style.top = Number(sole.value) / 10 + '%';
  }

  function captureFront(sample, frameSample, now) {
    front = sample;
    lastTrackedAt = now;
    if (sample.mode === 'full') {
      calibrationFrame = frameSample;
      const aspect = video.videoWidth / video.videoHeight;
      still.width = Math.min(video.videoWidth, 720);
      still.height = Math.round(still.width / aspect);
      still.getContext('2d').drawImage(video, 0, 0, still.width, still.height);
      crown.value = Math.round((frameSample.noseY - frameSample.span * 0.09) * 1000);
      sole.value = Math.round(frameSample.footY * 1000);
      showLines();
    }
    hold = null;
    sync();
    showCountdown(null);
    say('Front captured. Turn sideways and hold still for 3 seconds.');
  }

  function complete(sample) {
    side = sample;
    comparison = measure.compareViews(front, side);
    release();
    phase = 'complete';

    scanPreference.value =
      $('fitPreference').value || 'Regular';

    const notes = measure.proportions(front);
    const reference = front.mode === 'full' ? 'nose-to-foot span' : 'nose-to-hip span';
    $('bodyFitShoulderRatio').textContent = `${notes.shoulder}% of ${reference}`;
    $('bodyFitTorsoRatio').textContent = `Front ${comparison.front}% · Side ${comparison.side}% of ${reference}`;
    $('bodyFitHipRatio').textContent = `${notes.hip}% of shoulder landmark span`;
    $('bodyFitPairStatus').textContent = comparison.agrees ? 'Front and side projections agree on torso proportion.'
      : 'Torso proportions differ between views. Retake a view in the same position or continue with manual measurements.';
    sync();
    say('Front and side captured. Camera off.');
    const result = renderScanRecommendation();
    if (result) sizingMessage(comparison.agrees
      ? 'Scan complete. Enter your measured chest circumference (cm), choose your fit, then select Check size recommendation.'
      : 'Scan complete, but the views do not agree. Retake a view or use manual measurements.');
    results.scrollIntoView?.({block:'start', behavior:'auto'});
    if (comparison.agrees) measuredChest.focus({preventScroll:true});
  }


/* =========================================================
   BODYFIT — FRONT TO SIDE TRANSITION FIX
  ========================================================= */

function keepFront(sample, now) {
  const continuity = measure.continuity(front, sample, now, lastTrackedAt);
  if (!continuity.keep) {
    clearFront();
    side = null;
    comparison = null;
    hold = null;

    sync();
    showCountdown(null);

    say(
      continuity.reason === 'multiple' ? 'More than one person was detected. Scan again with one person visible.'
        : 'Tracking changed or was lost. Capture the front again in the same position.'
    );

    return false;
  }

  lastTrackedAt = continuity.trackedAt;
  if (!sample.ok) {
    hold = null;
    showCountdown(null);
    view.dataset.quality = "aligning";
    return true;
  }
  return true;
}


  function tick(now) {
    if (phase !== 'scanning') return;
    if (now - lastFrameAt > 3500) {
      interrupt('The camera stopped sending frames. Restart it or use manual measurements.');
      return;
    }
    scheduled = requestAnimationFrame(tick);
    if (hold && now - lastFrameAt > 750) {
      hold = null;
      showCountdown(null);
      view.dataset.quality = 'aligning';
      say(quality.waiting);
    }
    const videoFrame = observesVideoFrames ? presentedFrames : video.currentTime;
    if (video.readyState < 2 || videoFrame === lastVideoFrame || now - lastSample < 140) return;
    lastSample = now;
    lastFrameAt = now;
    lastVideoFrame = videoFrame;
    const width = video.videoWidth, height = video.videoHeight;
    try {
      sampleContext.drawImage(video, width * 0.24, height * 0.07, width * 0.52, height * 0.87, 0, 0, 24, 36);
      const lighting = measure.lightProblem(sampleContext.getImageData(0, 0, 24, 36).data);
      const people = lighting ? [] : detector.detectForVideo(video, now).landmarks;
      detectionFailures = 0;
      const mode = scanMode();
      const sample = measure.assess(people, width, height, front ? 'side' : 'front', lighting, mode, hold?.trackedSide);
      const continuous = keepFront(sample, now);
      draw(people?.length === 1 ? people[0] : null);
      if (!continuous) { view.dataset.quality = 'aligning'; return; }
      const progress = measure.advanceCapture(hold, sample, now);
      hold = progress.hold;
      showCountdown(progress.seconds);
      view.dataset.quality = progress.seconds > 0 ? 'holding' : 'aligning';
      if (progress.captured) {
        const capture = measure.summarizeCapture(hold.observations);
        if (front) complete(capture);
        else captureFront(capture, sample, now);
      } else if (sample.ok) say(progress.moved ? 'Hold restarted. Keep still.'
        : progress.seconds == null ? 'Position found. Hold still.' : 'Hold still. Capture in ' + progress.seconds + ' second(s).');
      else if (sample.reason === 'visibility' && front && mode === 'upper') say('Keep your face, near shoulder, elbow, and hip visible.');
      else say(quality[sample.reason] ?? instructionsByMode[mode][sample.reason]);
    } catch {
      hold = null;
      showCountdown(null);
      view.dataset.quality = 'aligning';
      if (++detectionFailures >= 3) interrupt('Pose detection stopped. Restart the scan or use manual measurements.');
      else say('Looking for your pose again. Hold still.');
    }
  }

  async function startCamera() {
    if (!dialog.open || cameraStage.hidden || phase === 'opening' || phase === 'scanning') return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !sampleContext || !overlayContext || !guideContext || !measure) {
      say('Camera access is unavailable on this device or page. Use manual measurements to continue.');
      return;
    }
    const request = ++revision;
    phase = 'opening';
    sync();
    say('Allow camera access when your browser asks.');
    let loadingModel = false;
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: 'user' }, width: { ideal: 960 }, height: { ideal: 720 }
      } });
      if (request !== revision) { nextStream.getTracks().forEach(track => track.stop()); return; }
      stream = nextStream;
      for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
        if (request === revision) interrupt('The camera disconnected. Restart it or use manual measurements.');
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      if (request !== revision) return;
      loadingModel = true;
      say('Loading the pose model on this device.');
      const nextDetector = await poseModel();
      if (request !== revision) { nextDetector.close(); return; }
      detector = nextDetector;
      phase = 'scanning';
      lastFrameAt = performance.now();
      lastTrackedAt = lastFrameAt;
      if (observesVideoFrames) {
        const countFrame = () => {
          if (request !== revision) return;
          presentedFrames++;
          videoCallback = video.requestVideoFrameCallback(countFrame);
        };
        videoCallback = video.requestVideoFrameCallback(countFrame);
      }
      sync();
      say('Move inside the guide to begin.');
      scheduled = requestAnimationFrame(tick);
    } catch (error) {
      if (request !== revision) return;
      const message = loadingModel ? 'The local pose model could not load. Use manual measurements or try again.'
        : error.name === 'NotAllowedError' ? 'Camera permission was denied. Allow access for this page or use manual measurements.'
          : 'Camera unavailable. Check that a camera is connected and free, or use manual measurements.';
      interrupt(message);
    }
  }

  start.addEventListener('click', startCamera);
  modes.addEventListener('change', () => reset());
  cancel.addEventListener('click', () => {
    reset('Scan cancelled. Camera off.');
    start.focus();
  });
  retakeFront.addEventListener('click', () => {
    reset('Ready to retake the front. Select Start scan when ready.');
    start.focus();
  });
  retakeSide.addEventListener('click', () => {
    window.JCNStudioBodyFit?.clearScan();
    release();
    side = null;
    comparison = null;
    phase = 'idle';
    sync();
    say('Ready to retake the side. Keep the camera in the same position.');
    start.focus();
  });
  function openManual() {
    dialog.querySelector('[data-fit-method="manual"]').click();
    $('fitShirtWidth').focus();
  }
  manual.addEventListener('click', openManual);
/* =========================================================
   BODYFIT 3.0 — ACCEPT SCAN AND CHECK SIZE
========================================================= */
function invalidateAssistedRecommendation() {
  window.JCNStudioBodyFit?.clearScan();
  if (phase === 'complete' && comparison?.agrees) {
    sizingMessage('Check size recommendation to confirm the updated measurement and fit.');
  }
}
measuredChest.addEventListener('input', invalidateAssistedRecommendation);
scanPreference.addEventListener('change', invalidateAssistedRecommendation);

accept.addEventListener('click', () => {

  if (phase !== 'complete' || !comparison?.agrees) {
    say('Complete both front and side captures first.');
    return;
  }

  const chest=measuredChest.valueAsNumber;

  if(!Number.isFinite(chest) ||
      chest<50 ||
      chest>180){

    window.JCNStudioBodyFit?.clearScan();

    sizingMessage('Enter a measured chest circumference from 50 to 180 cm.');

    measuredChest.focus();

    return;
  }

  const result = renderScanRecommendation({
    measuredChest:chest,
    preference:scanPreference.value
  });
  if (!result) return;
  if (result.size) {
    sizingMessage('Estimated recommended size: ' + result.size +
      (result.available ? '. Available for the selected color.' : '. Out of stock for the selected color.'));
  } else {
    sizingMessage('No size recommendation yet. See the explanation below or use manual measurements.');
  }
  $('bodyFitRecommendation')?.scrollIntoView?.({block:'nearest', behavior:'auto'});

});

  dialog.addEventListener('click', event => {
    const method = event.target.closest('[data-fit-method]')?.dataset.fitMethod;
    if (method === 'manual') reset();
    if (method === 'auto') acceptedNotice.hidden = true;
  });
  dialog.addEventListener('close', () => {
    $('bodyFitModeUpper').checked = true;
    reset();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (phase !== 'idle' || front)) reset('Scan cleared when you left the tab.');
  });
  window.addEventListener('pagehide', () => reset());

  scaleForm.addEventListener('input', event => {
    if (event.target !== scaleConfirm) scaleConfirm.checked = false;
    scaleStatus.textContent = '';
    showLines();
  });
  scaleForm.addEventListener('submit', event => {
    event.preventDefault();
    const estimate = measure.estimateScale(calibrationFrame, { heightCm: $('bodyFitHeight').valueAsNumber,
      crown: Number(crown.value) / 1000, sole: Number(sole.value) / 1000, confirmed: scaleConfirm.checked });
    scaleStatus.textContent = estimate.reason ? {
      full: 'Use a full-body capture to mark your known standing height.',
      height: 'Enter your known standing height.', confirm: 'Review the reference lines and confirm the camera position.',
      markers: 'Align the top line with your crown and the bottom line with the floor at your heels.'
    }[estimate.reason] : `Approximate front projection: ${estimate.shoulderCm} cm shoulder landmark span and ${estimate.torsoCm} cm shoulder to hip. Confirm with a tape measure for fit.`;
  });
  sync();
}
