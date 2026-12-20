// JCN Studio workspace presentation and reversible viewport controls.
(() => {
  const stage = document.getElementById('designStage');
  const controls = stage?.querySelector('.jcn-design-controls');
  if (!stage || !controls || document.getElementById('jcnV3Focus')) return;

  // A keyboard, a short phone or a scroll can place the floating support
  // launcher over the last camera control. Move only while the two intersect.
  if (window.matchMedia && document.querySelector) {
    const compact = window.matchMedia('(max-width: 840px)');
    const tools = document.querySelector('#designStage .view-tools');
    const protectedAreas = [...stage.querySelectorAll('.view-tools, .view-tabs, #jcnPreviewMode, #jcnArtworkSelection, #jcnFocusSelection')];
    let scheduled = false;
    function arrangeSupport() {
      if (scheduled || !tools) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        const chat = document.querySelector('.jcn-chat-toggle');
        if (!chat) return;
        if (!compact.matches && !chat.dataset.previewOffset) return;
        const launcher = chat.getBoundingClientRect();
        const base = launcher.top + (Number(chat.dataset.previewOffset) || 0);
        let top = base;
        if (compact.matches) {
          const boxes = protectedAreas.map(el => el.getBoundingClientRect())
            .filter(rect => rect.width && rect.right > launcher.left && rect.left < launcher.right)
            .sort((a, b) => b.bottom - a.bottom);
          for (const box of boxes) {
            if (box.bottom > top - 6 && box.top < top + launcher.height + 6) {
              top = box.top - launcher.height - 8;
            }
          }
        }
        const offset = Math.ceil(base - top);
        chat.dataset.previewOffset = String(offset);
        chat.style.translate = offset ? '0 -' + offset + 'px' : '';
      });
    }
    window.addEventListener('scroll', arrangeSupport, { passive: true });
    window.addEventListener('resize', arrangeSupport);
    if (tools && window.ResizeObserver) new ResizeObserver(arrangeSupport).observe(tools);
    arrangeSupport();
  }

  const flow = document.getElementById('jcnV3Flow');
  const steps = document.querySelector('#editorPanel .steps-list');
  if (flow && steps) {
    flow.append(steps);
    document.body.classList.add('jcn-premium-studio');
  }

  const garment = document.createElement('div');
  garment.className = 'jcn-v3-workspace-garment';
  const garmentName = document.createElement('strong');
  const garmentVariant = document.createElement('small');
  garment.append(garmentName, garmentVariant);
  document.querySelector('.jcn-focus-workspace-head')?.append(garment);

  function updateGarment() {
    const selected = window.JCNStudio3DBridge.selection();
    garment.hidden = window.JCNStudio3DBridge.step() !== 'design' || !selected;
    if (!selected) return;
    garmentName.textContent = selected.name;
    garmentVariant.textContent = [selected.size, selected.color].filter(Boolean).join(' / ');
  }
  window.addEventListener('jcn:studio3d-selection', updateGarment);
  updateGarment();

  const actions = document.createElement('div');
  actions.className = 'jcn-v3-actions';
  actions.setAttribute('role','group');
  actions.setAttribute('aria-label','Studio workspace layout');

  function makeButton(id, label, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jcn-v3-action';
    button.id = id;
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-pressed','false');
    actions.append(button);
    return button;
  }
  const focus = makeButton('jcnV3Focus','Focus 3D','Expand the 3D garment preview');
  const toolbar = makeButton('jcnV3Toolbar','Hide view controls','Collapse the camera and preview controls');
  controls.append(actions);

  let previousMode = null;
  function renderFocus(enabled) {
    stage.classList.toggle('jcn-v3-focus',enabled);
    focus.setAttribute('aria-pressed',String(enabled));
    focus.textContent = enabled ? 'Exit focus' : 'Focus 3D';
    focus.title = enabled ? 'Restore your previous workspace view' : 'Expand 3D garment preview';
    window.dispatchEvent(new Event('resize'));
  }
  function setFocus(enabled) {
    if (enabled) {
      const current = stage.querySelector('[data-studio-view][aria-pressed="true"]');
      previousMode = current?.dataset.studioView || stage.dataset.editorView || 'garment';
      // Use the existing controller rather than manipulating its internal mode state.
      stage.querySelector('#jcnViewReal3D')?.click();
    } else {
      renderFocus(false);
      if (!previousMode) return;
      const original = stage.querySelector(`[data-studio-view="${previousMode}"]`);
      previousMode = null;
      original?.click();
      return;
    }
    renderFocus(enabled);
  }
  window.addEventListener('jcn:studio3d-view-mode',()=>{
    if (!stage.classList.contains('jcn-v3-focus') || stage.dataset.editorView === 'garment') return;
    previousMode = null;
    renderFocus(false);
  });

  function syncFocusAvailability() {
    focus.disabled = stage.dataset.liveGarment !== 'true';
    if (focus.disabled && stage.classList.contains('jcn-v3-focus')) setFocus(false);
  }
  window.addEventListener('jcn:studio3d-surface',syncFocusAvailability);

  focus.addEventListener('click',()=>setFocus(!stage.classList.contains('jcn-v3-focus')));
  toolbar.addEventListener('click',()=>{
    const collapsed = stage.classList.toggle('jcn-v3-toolbar-collapsed');
    toolbar.setAttribute('aria-pressed',String(collapsed));
    toolbar.textContent = collapsed ? 'Show view controls' : 'Hide view controls';
  });
  window.addEventListener('jcn:studio3d-step',event=>{
    updateGarment();
    syncFocusAvailability();
    if (event.detail?.step !== 'design') {
      // Restore the UI when leaving design; never change artwork or selected item.
      if (stage.classList.contains('jcn-v3-focus')) setFocus(false);
      stage.classList.remove('jcn-v3-toolbar-collapsed');
      toolbar.setAttribute('aria-pressed','false');
      toolbar.textContent = 'Hide view controls';
    }
  });
  document.addEventListener('keydown',event=>{
    if (event.key === 'Escape' && stage.classList.contains('jcn-v3-focus') &&
        !event.defaultPrevented && document.body.dataset.jcnFocusStep === 'design') {
      event.preventDefault();
      setFocus(false);
      focus.focus();
    }
  });
})();
