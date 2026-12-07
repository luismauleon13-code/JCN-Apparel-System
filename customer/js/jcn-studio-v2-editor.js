// Responsive workspace modes for the standalone Studio.
(() => {
  const stage = document.getElementById('designStage');
  if (!stage?.hasAttribute('data-surface-artwork')) return;

  const bridge = window.JCNStudio3DBridge;
  const appShell = stage.closest('.app-shell');
  const printZone = document.getElementById('shirtPrintRegion');
  const workarea = printZone.closest('.jcn-editor-workarea') ?? printZone;
  const previewNote = document.getElementById('jcnEditorSurfaceNote');
  const garmentMeta = document.getElementById('jcnReviewGarmentMeta');
  const reviewPreviewNote = document.getElementById('jcnReviewPreviewNote');
  const modeButtons = stage.querySelectorAll('[data-studio-view]');
  const splitButton = document.getElementById('jcnViewSplit');
  const compact = window.matchMedia('(max-width: 840px)');
  const balance = document.getElementById('jcnSplitBalance');
  const balanceLabel = document.getElementById('jcnSplitBalanceLabel');
  const editingHint = document.getElementById('jcnSurfaceEditingHint');
  const feedback = document.getElementById('toast');
  const feedbackHome = feedback.parentElement;
  const feedbackNext = feedback.nextSibling;
  const footer = stage.querySelector('.jcn-design-footer');
  const printSpec = window.JCNStudioPrintSpec;
  const printStatus = document.getElementById('jcnPrintReadiness');
  const specPanel = document.getElementById('jcnPrintSpecification');
  const specVariants = document.getElementById('jcnPrintSpecVariants');
  const printGuide = document.getElementById('jcnPrintZoneNote');
  const printWarning = document.getElementById('jcnPrintZoneWarning');
  const resolution = document.getElementById('jcnImageResolution');
  const context = document.createElement('canvas').getContext('2d');
  const design = window.JCNStudioDesign;
  const artwork = bridge.artwork;
  const grips = document.getElementById('jcn2DTransformHandles');
  const directions = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
  let preferredMode = null;
  let specFrame = 0;
  let gesture = null;

  function syncGrips() {
    if (!grips) return;
    const selection = design.selection();
    const active = selection.find(layer => layer.id === design.selected()?.id);
    const box = active && !selection.some(layer => layer.locked) && context
      ? artwork.footprint(context, active, active.sourcePixels)
      : null;
    grips.hidden = !box || !['split', 'editor'].includes(stage.dataset.editorView) || bridge.step() !== 'design';
    if (grips.hidden) return;
    const halfWidth = box.width / 2;
    const halfHeight = box.height / 2;
    const points = {
      scale: [box.x + halfWidth * box.cos - halfHeight * box.sin, box.y + halfWidth * box.sin + halfHeight * box.cos],
      rotate: [box.x + halfHeight * box.sin, box.y - halfHeight * box.cos]
    };
    for (const button of grips.querySelectorAll('[data-2d-handle]')) {
      const [x, y] = points[button.dataset['2dHandle']];
      button.style.left = Math.max(0, Math.min(100, x)) + '%';
      button.style.top = Math.max(0, Math.min(100, y)) + '%';
    }
  }

  function canvasPoint(event, rect) {
    if (!rect.width || !rect.height) return null;
    return {x:(event.clientX - rect.left) / rect.width * 100, y:(event.clientY - rect.top) / rect.height * 100};
  }

  function moveGesture(event) {
    if (gesture?.pointer !== event.pointerId || !gesture.drag.movable) return;
    const {start, screenX, screenY, drag, kind, rect} = gesture;
    if (!gesture.moved && Math.hypot(event.clientX - screenX, event.clientY - screenY) <= 3) return;
    const to = canvasPoint(event, rect);
    if (!to) return;
    gesture.moved = true;
    if (!kind) {
      drag.move(to.x - start.x, to.y - start.y);
      return;
    }
    const from = {x:start.x - drag.initial.x, y:start.y - drag.initial.y};
    const target = {x:to.x - drag.initial.x, y:to.y - drag.initial.y};
    if (Math.hypot(from.x, from.y) > 0.1 && (kind === 'scale' || Math.hypot(target.x, target.y) > 0.1)) {
      drag.set(kind, artwork.handleValue(kind, drag.initial[kind], from, target));
    }
  }

  function finishGesture(commit) {
    if (!gesture) return;
    const {pointer, drag} = gesture;
    gesture = null;
    if (printZone.hasPointerCapture(pointer)) printZone.releasePointerCapture(pointer);
    drag.finish(commit);
  }

  workarea.addEventListener('pointerdown', event => {
    if (event.button !== 0 || gesture || bridge.step() !== 'design') return;
    // Touch browsers can send a small layer's hit to the surrounding preview.
    const target = event.pointerType === 'touch' && !event.target.closest('[data-layer-id], [data-2d-handle]')
      ? document.elementFromPoint(event.clientX, event.clientY) : event.target;
    if (!printZone.contains(target)) return;
    const grip = target.closest('[data-2d-handle]');
    const item = target.closest('[data-layer-id]');
    if (!grip && !item) {
      design.clearSelection();
      return;
    }
    const id = grip ? design.selected()?.id : Number(item.dataset.layerId);
    const rect = printZone.getBoundingClientRect();
    const start = canvasPoint(event, rect);
    if (!start) return;
    const drag = design.beginSurfaceTransform(design.side(), id);
    if (!drag) return;
    event.preventDefault();
    const focus = grip ?? printZone.querySelector(`[data-layer-id="${id}"]`);
    focus?.focus({preventScroll:true});
    printZone.setPointerCapture(event.pointerId);
    gesture = {pointer:event.pointerId, id, drag, kind:grip?.dataset['2dHandle'], rect,
      start, screenX:event.clientX, screenY:event.clientY, moved:false};
  });
  workarea.addEventListener('touchstart', event => {
    if (gesture && event.touches.length === 1 && event.cancelable) event.preventDefault();
  }, {passive:false});
  printZone.addEventListener('pointermove', moveGesture);
  printZone.addEventListener('pointerup', event => {
    if (gesture?.pointer !== event.pointerId) return;
    moveGesture(event);
    finishGesture(true);
  });
  for (const event of ['pointercancel', 'lostpointercapture']) {
    printZone.addEventListener(event, pointer => {
      if (gesture?.pointer === pointer.pointerId) finishGesture(false);
    });
  }
  printZone.addEventListener('click', event => {
    const item = event.target.closest('[data-layer-id]');
    if (!item || event.detail !== 0) return;
    const id = Number(item.dataset.layerId);
    design.selectSurfaceLayer(design.side(), id);
    printZone.querySelector(`[data-layer-id="${id}"]`)?.focus({preventScroll:true});
  });
  printZone.addEventListener('keydown', event => {
    const direction = directions[event.key];
    if (!direction || gesture) return;
    const grip = event.target.closest('[data-2d-handle]');
    if (grip) {
      const kind = grip.dataset['2dHandle'];
      const drag = design.beginSurfaceTransform(design.side(), design.selected()?.id);
      if (!drag) return;
      event.preventDefault();
      drag.set(kind, drag.initial[kind] + (direction[0] || -direction[1]) * (event.shiftKey ? 10 : 1));
      drag.finish(true);
      return;
    }
    const item = event.target.closest('[data-layer-id]');
    if (!item) return;
    const id = Number(item.dataset.layerId);
    design.selectSurfaceLayer(design.side(), id);
    if (design.nudgeSelection(direction[0] * (event.shiftKey ? 5 : 1), direction[1] * (event.shiftKey ? 5 : 1))) {
      event.preventDefault();
      printZone.querySelector(`[data-layer-id="${id}"]`)?.focus({preventScroll:true});
    }
  });
  window.addEventListener('blur', () => finishGesture(false));
  window.addEventListener('jcn:studio3d-view-mode', () => finishGesture(false));

  function updateMode() {
    if (bridge.step() !== 'design') {
      editingHint.hidden = true;
      if (balanceLabel) balanceLabel.hidden = true;
      if (grips) grips.hidden = true;
      return;
    }
    const engine = window.JCNStudio3D;
    const direct = Boolean(engine?.directArtworkAvailable());
    const canPreview = engine?.surfaceState() === 'ready';
    const requested = preferredMode ?? (direct && splitButton ? 'split' : 'editor');
    const mode = !canPreview || (requested === 'split' && compact.matches) ? 'editor' : requested;
    const modeChanged = stage.dataset.editorView !== mode;
    stage.dataset.editorView = mode;
    stage.dataset.liveGarment = String(canPreview);
    editingHint.hidden = !direct || mode === 'editor';
    if (balanceLabel) balanceLabel.hidden = mode !== 'split';
    for (const button of modeButtons) {
      const active = button.dataset.studioView === mode;
      button.disabled = button.dataset.studioView !== 'editor' && !canPreview;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('active', active);
    }

    const framing = mode === 'avatar' ? 'full' : 'shirt';
    if (mode !== 'editor' && engine && engine.framing() !== framing) {
      engine.setMode('3d', framing);
    }
    if (modeChanged) window.dispatchEvent(new Event('jcn:studio3d-view-mode'));
    syncGrips();
  }

  function updatePrintSide() {
    const side = window.JCNStudioDesign?.side() === 'back' ? 'Back' : 'Front';
    stage.dataset.printSide = side.toLowerCase();
    const label = side + ' artwork area';
    if (printZone.getAttribute('aria-label') !== label) printZone.setAttribute('aria-label', label);
  }

  function updatePreviewNote() {
    const product = bridge.selection();
    const surface = window.JCNStudio3D?.surfaceState?.();
    // A mapped model's 2D outline also works without a WebGL context.
    const chart=product?.model?.chart;
    const projection=product?.model?.editorProjection;
    if (projection) {
      stage.dataset.printReference = 'authored';
      stage.style.setProperty('--cut-outline','url('+JSON.stringify(projection.outline)+')');
      stage.style.setProperty('--cut-aspect',String(projection.aspect));
      stage.style.setProperty('--print-top',projection.top+'%');
      stage.style.setProperty('--print-width',projection.width+'%');
    } else {
      for(const name of ['--cut-outline','--cut-aspect','--print-top','--print-width']) stage.style.removeProperty(name);
      if (chart === 'reference-tee-torso-v1') stage.dataset.printReference = 'tshirt';
      else if (chart === 'oversized-tee-front-back-v1') stage.dataset.printReference = 'oversized-tee';
      else if (chart === 'classic-regular-tee-front-back-v1') stage.dataset.printReference = 'classic-regular-tee';
      else delete stage.dataset.printReference;
    }
    garmentMeta.hidden = !product;
    garmentMeta.textContent = product ? product.category + ' · ' + (product.fit || 'Fit unverified') : '';
    reviewPreviewNote.hidden = bridge.step() !== 'review' || surface !== 'ready';
    const note = surface === 'ready'
      ? 'Use the dashed print boundary to position artwork.'
      : product?.model && surface !== 'unavailable'
        ? 'Preparing the garment surface preview…'
        : 'A verified surface preview is unavailable for this product. You can still edit in 2D.';
    if (previewNote.textContent !== note) previewNote.textContent = note;
  }

  const sideName = side => ({ front: 'Front', back: 'Back' }[side] || side);
  const cm = number => Number(number.toFixed(2));
  const dimensions = box => `${cm(box.width)} × ${cm(box.height)} cm`;
  const readiness = {
    no_artwork: 'Add visible artwork to check production readiness.',
    blocked: 'Production blocked. Check the artwork warnings below.',
    pending_measurements: printSpec.pendingMeasurement,
    pending_requirements: 'Pending print process requirements.',
    pending_production_review: 'Checks passed. Pending production review.'
  };

  function resolutionText(item) {
    if (!item.sourcePixels) return printSpec.warningText.image_pixels_unavailable;
    const { width, height } = item.sourcePixels;
    const density = item.artworkDpi
      ? `${Math.floor(item.artworkDpi.effective)} effective DPI estimated`
      : 'Effective DPI pending measurement confirmation';
    return `Image ${width} × ${height} px. ${density}.`;
  }

  function appendText(parent, tag, content) {
    const element = document.createElement(tag);
    element.textContent = content;
    parent.append(element);
    return element;
  }

  function renderReview(specification) {
    specPanel.dataset.readiness = specification.status;
    printStatus.textContent = readiness[specification.status];
    specVariants.replaceChildren();
    for (const variant of specification.variants) {
      const details = document.createElement('div');
      appendText(details, 'h4', `${variant.size} · ${variant.color} · Qty ${variant.quantity}`);
      for (const zone of variant.zones) {
        const area = zone.areaCm ? dimensions(zone.areaCm) :
          zone.supported ? printSpec.pendingMeasurement : printSpec.warningText.unsupported_zone;
        appendText(details, 'p', `${sideName(zone.side)} · ${area}`);
        if (zone.warnings.includes('placement_pending')) {
          appendText(details, 'p', printSpec.warningText.placement_pending);
        }
        if (zone.measurementSource) appendText(details, 'p', `Source · ${zone.measurementSource}`);
        if (!zone.artwork.length) continue;
        const list = document.createElement('ul');
        details.append(list);
        for (const item of zone.artwork) {
          const row = appendText(list, 'li', item.name || item.kind);
          if (item.dimensionsCm) appendText(row, 'p', `Artwork · ${dimensions(item.dimensionsCm)}`);
          if (item.placementCm) {
            const { landmark, x, y } = item.placementCm;
            appendText(row, 'p', `Center · X ${cm(x)} cm, Y ${cm(y)} cm from ${landmark}`);
          }
          if (item.kind === 'image') appendText(row, 'p', resolutionText(item));
          for (const warning of item.warnings.filter(code => code !== 'image_pixels_unavailable')) {
            const text = appendText(row, 'p', printSpec.warningText[warning]);
            text.className = 'jcn-print-spec-warning';
          }
        }
      }
      specVariants.append(details);
    }
  }

  function updatePrintSpecification() {
    specFrame = 0;
    const step = bridge.step();
    const product = bridge.selection();
    const review = step === 'review' && product;
    specPanel.hidden = !review;
    printWarning.hidden = true;
    resolution.hidden = true;
    if (!product || step === 'shirt') return;
    const variants = review ? window.JCNStudioPhase1State.snapshot().variants : [product];
    const preview = printSpec.previewArtwork(context, bridge.layers());
    const specification = printSpec.specification(product, variants, preview, window.JCNStudioDTFEditor?.measurements());
    if (review) {
      renderReview(specification);
      return;
    }

    const zones = specification.variants[0].zones;
    const outside = zones.filter(zone => zone.artwork.some(item => item.warnings.includes('outside_print_area')));
    if (outside.length) {
      printWarning.textContent = `Artwork extends past the ${outside.map(zone => zone.side).join(' and ')} print area. Adjust placement before production.`;
      printWarning.hidden = false;
    }
    const editSide = window.JCNStudioDesign.side();
    stage.dataset.printOverflow = String(outside.some(zone => zone.side === editSide));
    const selected = window.JCNStudioDesign.selected();
    const item = zones.find(zone => zone.side === selected?.side)?.artwork.find(item => item.id === selected.id);
    if (item?.kind === 'image') {
      const messages = item.warnings.filter(code => ['below_minimum_dpi', 'dpi_requirement_pending'].includes(code));
      resolution.textContent = [resolutionText(item), ...messages.map(code => printSpec.warningText[code])].join(' ');
      resolution.classList.toggle('jcn-print-spec-warning', messages.includes('below_minimum_dpi'));
      resolution.hidden = false;
    }
    const side = ['front', 'back'].includes(bridge.view()) ? bridge.view() : editSide;
    const zone = zones.find(zone => zone.side === side);
    printGuide.textContent = zone?.supported
      ? `${sideName(side)} print area · ${zone.areaCm ? dimensions(zone.areaCm) : printSpec.pendingMeasurement}` : '';
  }

  function schedulePrintSpecification() {
    if (!specFrame) specFrame = requestAnimationFrame(updatePrintSpecification);
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      preferredMode = button.dataset.studioView;
      updateMode();
    });
  }
  compact.addEventListener('change', updateMode);
  balance?.addEventListener('input', () => {
    const share = Number(balance.value);
    stage.style.setProperty('--jcn-2d-share', share + 'fr');
    stage.style.setProperty('--jcn-3d-share', 100 - share + 'fr');
    balance.setAttribute('aria-valuetext', share + '% of canvas width for 2D');
  });
  window.addEventListener('jcn:studio-draft-presentation', event => {
    preferredMode = event.detail;
    updateMode();
  });
  window.addEventListener('jcn:studio3d-step', () => {
    finishGesture(false);
    if (bridge.step() === 'design') {
      footer.append(feedback);
      if (appShell) appShell.scrollTop = 0;
    }
    else feedbackHome.insertBefore(feedback, feedbackNext);
    updateMode();
    updatePrintSide();
    updatePreviewNote();
    schedulePrintSpecification();
  });
  window.addEventListener('jcn:studio3d-selection', () => {
    updatePreviewNote();
    schedulePrintSpecification();
  });
  window.addEventListener('jcn:studio3d-surface', () => {
    updateMode();
    updatePreviewNote();
  });
  window.addEventListener('jcn:studio3d-layers', () => {
    if (gesture && design.selected()?.id !== gesture.id) {
      // A mode change, undo, or side switch can replace the captured layer.
      finishGesture(false);
    }
    syncGrips();
    updatePrintSide();
    schedulePrintSpecification();
  });
  window.addEventListener('jcn:studio3d-view', schedulePrintSpecification);
  window.addEventListener('jcn:studio-price-result', schedulePrintSpecification);
})();
