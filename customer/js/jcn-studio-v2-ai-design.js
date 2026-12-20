(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const tool = get('jcnAIAssistantTool');
  const editor = window.JCNStudioAIDesign;
  if (!tool || !editor) return;

  const endpoint = '/api/customer/studio-v2/ai-design';
  const form = get('jcnAIForm');
  const prompt = get('jcnAIPrompt');
  const style = get('jcnAIStyle');
  const placement = get('jcnAIPlacement');
  const paletteLabel = get('jcnAIPaletteLabel');
  const paletteList = get('jcnAIPalette');
  const status = get('jcnAIStatus');
  const generate = get('jcnAIGenerate');
  const apply = get('jcnAIApply');
  const preview = get('jcnAIPreview');
  const empty = get('jcnAIEmpty');
  const variationLabel = get('jcnAIVariationLabel');
  const variation = get('jcnAIVariation');
  const start = get('jcnAIStart');
  const introForm = get('jcnAIStartForm');
  const dockForm = get('jcnAIDockForm');
  const startHint = get('jcnAIStartHint');
  const jump = get('jcnAIJump');
  const token = () => localStorage.getItem('customerToken');
  const colors = ['#FCF1D6', '#F3CC65', '#BFE4DA', '#191611', '#452C25', '#192C45'];
  const hexColor = /^#[a-f0-9]{6}$/i;

  let available = false;
  let enabled = false;
  let providerReady = false;
  let session;
  let discovery = 0;
  let context;
  let palette = [];
  let results = [];
  let previewUrl;
  let pending;

  function luminance(color) {
    return [0.2126, 0.7152, 0.0722].reduce((total, weight, index) => {
      const channel = parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255;
      return total + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    }, 0);
  }

  function paletteFor(garment) {
    if (!hexColor.test(garment)) return [colors[0], colors[1], colors[3]];
    const fabric = luminance(garment);
    const contrast = color => {
      const ink = luminance(color);
      return (Math.max(ink, fabric) + 0.05) / (Math.min(ink, fabric) + 0.05);
    };
    return [...colors].sort((first, second) => contrast(second) - contrast(first)).slice(0, 3);
  }

  function message(text = '', error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  const dialog = get('jcnAIConfirm');
  const download = get('jcnAIDownload');
  let credits, approval;
  function renderCredits(next) {
    credits = next;
    const meter = get('jcnAICredits');
    const verified = Number.isInteger(next?.remaining) && Number.isInteger(next.limit);
    meter.hidden = !verified;
    if (verified) {
      meter.max = next.limit;
      meter.value = next.remaining;
    }
    get('jcnAICount').textContent = verified ? next.remaining + ' of ' + next.limit + ' remaining' : 'Image generation paused';
    get('jcnAINotice').textContent = verified ?
      (next.remaining === 0 ? 'No credits available. ' : 'Make every prompt count. Up to ' + next.limit + ' daily. ') +
      'Credits reset at midnight in Manila.' + (next.held ? ' ' + next.held + ' on hold for verification.' : '') :
      'You can still prepare your prompt and customize manually.';
  }

  function updateCapability(state) {
    providerReady = state.available === true;
    available = providerReady && state.paid === true && !state.credits?.reason;
    renderCredits(state.credits);
    syncButtons();
  }

  async function refreshCredits(keepMessage = false) {
    const current = session;
    if (!current || current !== token() || pending || !enabled) return;
    const version = ++discovery;
    try {
      const res = await fetch(endpoint + '/status', {
        cache: 'no-store', headers: { Authorization: 'Bearer ' + current }, signal: AbortSignal.timeout(10000)
      });
      const state = await res.json();
      if (version !== discovery || current !== token() || pending) return;
      if (!res.ok || !state.enabled) return discover();
      updateCapability(state);
      if (keepMessage !== true && (!available || !results.length)) message(availabilityMessage());
    } catch {
      if (version === discovery && !pending) updateCapability({});
    }
  }

  get('jcnAIEnhance').addEventListener('click', () => {
    const brief = prompt.value.trim();
    if (!brief) {
      prompt.focus();
      prompt.reportValidity?.();
      message('Describe your subject first.');
      return;
    }
    const note = ' Style: ' + style.value + '. Use clear outlines, balanced spacing and a transparent background. Keep all lettering exactly as written.';
    if (!brief.endsWith(note) && brief.length + note.length <= 600) {
      prompt.value = brief + note;
      clearResults();
    } else if (!brief.endsWith(note)) {
      message('Shorten your prompt to leave room for style guidance.');
    }
    prompt.focus();
  });
  get('jcnAIManual').addEventListener('click', () => {
    if (window.JCNStudio3DBridge.step() === 'shirt') {
      if (window.JCNStudioPhase1State.canContinue()) get('nextToDesign').click();
      else get('jcnV2SizeChoices').scrollIntoView({ block: 'center' });
    }
    if (tool.getAttribute('aria-expanded') === 'true') tool.click();
  });
  get('jcnAIEdit').addEventListener('click', () => { approval = null; dialog.close(); prompt.focus(); });
  dialog.addEventListener('cancel', () => { approval = null; });
  window.addEventListener('focus', refreshCredits);
  // An open session may cross the Manila date boundary without a focus event.
  if (window.setTimeout) {
    function scheduleReset() {
      const day = 86400000;
      const untilMidnight = day - ((Date.now() + 8 * 3600000) % day);
      window.setTimeout(() => { refreshCredits(); scheduleReset(); }, untilMidnight + 1000);
    }
    scheduleReset();
  }
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) refreshCredits();
  });

  function availabilityMessage() {
    if (credits?.reason === 'quota_exceeded') return 'Your daily limit is reached. Continue manually or return after midnight in Manila.';
    if (credits?.reason === 'busy') return 'A design is already in progress. Please wait.';
    if (credits?.reason === 'global_limit') return 'Today’s studio allowance is used up. Manual tools are still available.';
    if (credits?.reason) return 'Generation is paused. You can continue with manual customization.';
    if (!providerReady) return 'Image generation is currently unavailable.';
    return available ? '' : 'Image generation is currently paused.';
  }

  function syncButtons() {
    const firstStep = window.JCNStudio3DBridge.step() === 'shirt';
    const confirmed = window.JCNStudioPhase1State.canContinue();
    const host = firstStep ? introForm : dockForm;
    if (form.parentElement !== host) host.append(form);
    start.hidden = !enabled || !firstStep;
    jump.hidden = start.hidden;
    startHint.textContent = confirmed ? availabilityMessage() :
      'Your idea stays here while you add an item and confirm your selection.';
    const needsSelection = firstStep && !confirmed;
    generate.formNoValidate = needsSelection;
    generate.disabled = !enabled || Boolean(pending) ||
      (!needsSelection && (!available || !prompt.value.trim() || (!firstStep && !context)));
    generate.textContent = needsSelection ? 'Choose Size & Color' :
      results.length ? 'Generate Another' : 'Generate Design';
    generate.setAttribute('aria-busy', String(Boolean(pending)));
    apply.disabled = !context || Boolean(pending) || !results[variation.value] || results[variation.value].applied;
  }

  function showPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const design = results[variation.value];
    preview.hidden = !design;
    empty.hidden = Boolean(design);
    download.hidden = !design;
    download.removeAttribute('href');
    if (design) {
      previewUrl = URL.createObjectURL(design.blob);
      download.href = previewUrl;
      preview.src = previewUrl;
      preview.alt = `Generated design ${Number(variation.value) + 1}, ${placement.value} print`;
    } else {
      previewUrl = undefined;
      preview.removeAttribute('src');
      preview.alt = '';
    }
    syncButtons();
  }

  function clearResults() {
    approval = null;
    if (dialog.open) dialog.close();
    const interrupted = pending && credits?.day;
    pending?.abort();
    pending = undefined;
    if (interrupted) {
      available = false;
      refreshCredits();
    }
    results = [];
    variation.replaceChildren();
    variationLabel.hidden = true;
    showPreview();
    message(availabilityMessage());
  }

  function refreshContext() {
    const current = editor.artworkContext();
    if (JSON.stringify(current) === JSON.stringify(context)) return syncButtons();
    const enteringDesign = !context && current;
    context = current;
    if (enteringDesign && !placement.value) placement.value = window.JCNStudioDesign.side();
    const garmentHex = current?.colorHex || current?.color;
    const hasGarmentHex = hexColor.test(garmentHex);
    palette = current ? paletteFor(garmentHex) : [];
    paletteLabel.textContent = hasGarmentHex ? `Suggested inks for ${current.color}` : 'Suggested ink colors';
    paletteList.replaceChildren(...palette.map(color => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.backgroundColor = color;
      item.append(swatch, document.createTextNode(color));
      return item;
    }));
    if (hasGarmentHex) preview.style.setProperty('--jcn-ai-garment', garmentHex);
    else preview.style.removeProperty('--jcn-ai-garment');
    clearResults();
  }

  async function discover() {
    const version = ++discovery;
    const currentToken = token();
    if (session && currentToken !== session) {
      if (tool.getAttribute('aria-expanded') === 'true') tool.click();
      prompt.value = '';
    }
    enabled = false;
    providerReady = false;
    session = currentToken;
    available = false;
    tool.hidden = true;
    tool.parentElement.classList.remove('jcn-ai-enabled');
    clearResults();
    if (!currentToken) return;
    try {
      const response = await fetch(endpoint + '/status', {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${currentToken}` }
      });
      if (!response.ok) return;
      const state = await response.json();
      if (version !== discovery || token() !== currentToken || state.enabled !== true) return;
      enabled = true;
      updateCapability(state);
      tool.hidden = false;
      tool.parentElement.classList.add('jcn-ai-enabled');
      refreshContext();
      clearResults();
    } catch {
      // Do not infer authorization from storage. Only show manual guidance on a network error.
      if (token() === currentToken && version === discovery) {
        enabled = true;
        updateCapability({});
        clearResults();
      }
    }
  }

  function readResults(response) {
    const { results: images } = response ?? {};
    if (!Array.isArray(images) || images.length > 3) throw Error('Invalid design response.');
    let bytes = 0;
    return images.map(image => {
      if (image?.mimeType !== 'image/png' || typeof image.base64 !== 'string' || image.base64.length > 4_000_000) {
        throw Error('Invalid design image.');
      }
      const binary = atob(image.base64);
      bytes += binary.length;
      if (!binary.startsWith('\x89PNG\r\n\x1a\n') || bytes > 3_000_000) throw Error('Invalid design image.');
      const blob = new Blob([Uint8Array.from(binary, byte => byte.charCodeAt(0))], { type: 'image/png' });
      return { blob, applied: false };
    });
  }

  const failureMessages = {
    disabled: 'The AI Assistant is unavailable.',
    provider_unavailable: 'Image generation is currently unavailable.',
    generation_disabled: 'Image generation is currently paused.',
    invalid_selection: 'Stock or product details changed. Confirm your selection again.',
    duplicate: 'This request has already been received.',
    busy: 'A design is already processing. Check again in a few minutes.',
    quota_exceeded: 'The daily design limit has been reached. Try again tomorrow.',
    global_limit: 'Today’s studio allowance is used up. Manual tools remain available.',
    quota_unavailable: 'We could not verify the design allowance. Please try later.',
    rate_limit: 'Design requests are busy. Wait a few minutes before generating again.',
    provider_auth: 'The image service is unavailable. Please contact JCN.',
    billing: 'Image generation is paused. Please contact JCN.',
    invalid_image: 'The returned image could not be used. Try a simpler design.',
    prompt_rejected: 'Please revise your description and try again.',
    invalid_request: 'Check your prompt and print options, then try again.',
    timeout: 'Generation timed out. Wait a few minutes before starting another design.'
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    refreshContext();
    if (generate.disabled) return;
    if (window.JCNStudio3DBridge.step() === 'shirt') {
      if (!window.JCNStudioPhase1State.canContinue()) {
        const hasItems = window.JCNStudioPhase1State.snapshot().variants.length > 0;
        const target = hasItems ? get('jcnV2Check') : get('jcnV2SizeChoices').querySelector('button:not(:disabled)');
        (target || get('jcnFocusProductHero')).scrollIntoView({ block: 'center' });
        target?.focus({ preventScroll: true });
        return;
      }
      get('nextToDesign').click();
      refreshContext();
      if (!context) return;
      if (tool.getAttribute('aria-expanded') !== 'true') tool.click();
      get('jcnAIAssistantPanel').scrollIntoView({ block: 'nearest' });
    }
    if (!context || !available || !prompt.value.trim() || pending) return;
    if (!session || token() !== session) {
      message('Sign in again to generate a design.', true);
      return;
    }
    if (!credits || credits.remaining < 1 || !Number.isInteger(credits.remaining)) {
      message('Refresh your daily allowance before generating.', true);
      return;
    }
    if (approval || dialog.open) return;
    approval = { context: JSON.stringify(context), value: prompt.value, style: style.value,
      side: placement.value, token: session, remaining: credits.remaining, day: credits.day };
    get('jcnAIReviewPrompt').textContent = prompt.value.trim();
    get('jcnAICharge').textContent = 'You are about to use 1 of your daily AI design credits. Check that your prompt describes the design you want.';
    get('jcnAIProjected').textContent = 'After success · ' + (credits.remaining - 1) + ' of ' + credits.limit + ' remaining';
    dialog.showModal();
  });

  get('jcnAIProceed').addEventListener('click', async () => {
    const accepted = approval;
    approval = null;
    if (!accepted || !dialog.open) return;
    dialog.close();
    refreshContext();
    if (!available || pending || accepted.token !== token() || accepted.token !== session ||
        accepted.context !== JSON.stringify(context) || accepted.side !== placement.value ||
        accepted.style !== style.value || accepted.value !== prompt.value ||
        accepted.remaining !== credits?.remaining || accepted.day !== credits?.day) {
      message('Review your selection and credits before confirming again.', true);
      return;
    }
    ++discovery;
    const original = JSON.stringify(context);
    let needsRefresh = Boolean(credits?.day);
    const controller = new AbortController();
    pending = controller;
    syncButtons();
    message('Generating your design…');
    const request = {
      prompt: prompt.value.trim(), style: style.value, placement: placement.value,
      garment: { category: context.category, color: context.color }, palette,
      selection: {
        productId: context.productId, modelId: context.modelId,
        size: context.size, variants: context.variants
      }
    };
    try {
      const response = await fetch(endpoint + '/generate', {
        method: 'POST',
        cache: 'no-store',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(110_000)]),
        headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), 'X-JCN-Confirm': 'one-credit' },
        body: JSON.stringify(request)
      });
      const data = await response.json();
      if (pending !== controller) return;
      if (token() !== session) return discover();
      if (original !== JSON.stringify(editor.artworkContext()) || request.placement !== placement.value) {
        refreshContext();
        return;
      }
      if (data?.credits) {
        needsRefresh = false;
        renderCredits(data.credits);
        if (credits.reason || !credits.remaining) available = false;
      }
      if (!response.ok) {
        const signIn = response.status === 401 || response.status === 403;
        message(signIn ? 'Sign in again to generate a design.' :
          failureMessages[data?.code] || 'Design generation failed. Try again.', true);
        return;
      }
      const generated = readResults(data);
      if (!generated.length) {
        message('No designs were returned. Try a different prompt.');
        return;
      }
      results = [...results, ...generated].slice(-3);
      variation.replaceChildren(...results.map((_, index) => new Option(`Design ${index + 1}`, index)));
      variation.value = String(results.length - 1);
      variationLabel.hidden = results.length < 2;
      message('Review the artwork, then apply it to the ' + placement.value + '.' +
        (credits?.remaining === 0 ? ' Daily limit reached. You can keep editing manually.' : ''));
      showPreview();
    } catch (error) {
      if (pending === controller) {
        message(error.name === 'TimeoutError' ? failureMessages.timeout : 'Design generation failed. Try again.', true);
      }
    } finally {
      if (pending === controller) {
        pending = undefined;
        if (needsRefresh) {
          available = false;
          refreshCredits(true);
        }
      }
      syncButtons();
    }
  });

  apply.addEventListener('click', async () => {
    refreshContext();
    if (apply.disabled) return;
    if (!session || token() !== session) {
      message('Sign in again to apply a design.', true);
      return;
    }
    const design = results[variation.value];
    const controller = new AbortController();
    pending = controller;
    variation.disabled = true;
    syncButtons();
    message('Adding artwork…');
    try {
      const sideRequested = placement.value;
      const isCurrent = () => pending === controller && session === token() &&
        placement.value === sideRequested && results[variation.value] === design;
      const response = await fetch(endpoint + '/status', {
        cache: 'no-store', headers: { Authorization: 'Bearer ' + session },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      });
      if (!response.ok || (await response.json()).enabled !== true || !isCurrent()) {
        throw Error('Check your session and selected artwork, then try again.');
      }
      const { side } = await editor.applyArtwork({
        blob: design.blob, placement: sideRequested, context, signal: controller.signal, isCurrent
      });
      if (pending !== controller) return;
      design.applied = true;
      if (window.matchMedia?.('(max-width: 840px)').matches) {
        get('designStage')?.scrollIntoView?.({ block: 'start' });
      }
      message(`Artwork added to the ${side} print area.`);
    } catch (error) {
      if (pending === controller) message(error.message, true);
    } finally {
      if (pending === controller) pending = undefined;
      variation.disabled = false;
      syncButtons();
    }
  });

  form.addEventListener('input', clearResults);
  document.querySelector?.('.jcn-focus-workspace-head')?.append(jump);
  tool.addEventListener('click', () => {
    if (!window.matchMedia?.('(max-width: 840px)').matches) return;
    // On phones the tool panel is below the canvas and the navigation bar is fixed.
    window.requestAnimationFrame(() => {
      if (tool.getAttribute('aria-expanded') === 'true') {
        get('jcnAIAssistantPanel').scrollIntoView({ block: 'start' });
      }
    });
  });
  jump.addEventListener('click', () => {
    start.scrollIntoView({ block: 'center' });
    prompt.focus({ preventScroll: true });
  });
  form.addEventListener('click', event => {
    const example = event.target.closest('[data-ai-prompt]');
    if (!example) return;
    prompt.value = example.dataset.aiPrompt;
    style.value = example.dataset.aiStyle;
    clearResults();
    prompt.focus();
  });
  window.addEventListener('jcn:studio-selection-updated', refreshContext);
  window.addEventListener('jcn:studio3d-edit-side', event => {
    if (event.detail.side !== placement.value) {
      const hadArtwork = pending || results.length;
      placement.value = event.detail.side;
      clearResults();
      if (hadArtwork) message('Print side changed. Check your design before generating again.');
    }
  });
  variation.addEventListener('change', () => {
    message();
    showPreview();
  });
  preview.addEventListener('error', () => {
    clearResults();
    message('This artwork could not be previewed. Generate a new design.', true);
  });
  for (const event of ['jcn:studio3d-step', 'jcn:studio3d-selection']) {
    window.addEventListener(event, refreshContext);
  }
  window.addEventListener('jcn:studio3d-step', event => {
    if (enabled && event.detail.step === 'design' && prompt.value.trim() &&
        tool.getAttribute('aria-expanded') !== 'true') tool.click();
  });
  window.addEventListener('storage', event => {
    if (event.key === 'customerToken' || event.key === null) discover();
  });
  discover();
})();
