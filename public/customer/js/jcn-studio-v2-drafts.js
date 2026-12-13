
 // Coordinates the local workspace with the owner-scoped draft store.
(() => {
  // =========================================================
  // API CONFIGURATION
  // Local Live Server (5500) -> Express backend (5000)
  // Deployed application -> same-origin /api
  // =========================================================

  const IS_LOCAL_LIVE_SERVER =
    ['localhost', '127.0.0.1'].includes(window.location.hostname) &&
    window.location.port === '5500';

  const API_BASE = IS_LOCAL_LIVE_SERVER
    ? (window.location.origin + "")
    : '';

  const SESSION_URL = `${API_BASE}/api/customer/studio/session`;

  const core = window.JCNStudioDrafts;
  const bridge = window.JCNStudioDraftBridge;
  const $ = id => document.getElementById(id);

  const dialog = $('jcnDesignsDialog');
  const list = $('jcnDesignsList');
  const feedback = $('jcnDesignsFeedback');
  const indicator = $('jcnDraftStatus');
  let showDraftStatus = false;
  const recover = $('jcnRecoverDraft');
  const importLegacy = $('jcnImportDraft');
  const nameDialog = $('jcnDraftNameDialog');

  const cloudEnabled =
    document.body.hasAttribute('data-jcn-cloud-drafts') &&
    window.JCNStudioCloudDrafts;

  const syncLabels = {
    syncing: 'Syncing to account…',
    synced: 'Synced to account',
    pending: 'Cloud sync pending',
    conflict: 'Cloud conflict · open My Designs'
  };

  const syncStates = new Map();

  let owner, store, active, lastId, cloud;
  let busy = false;
  let leaving = false;
  let fingerprint;
  let conflict = false;
  let explicitSave = false, lastFailure;

  const notice = message =>
    window.dispatchEvent(
      new CustomEvent('jcn:studio-notice', { detail: message })
    );

  const labels = {
    unsaved: 'Unsaved changes',
    saving: 'Saving…',
    saved: 'Saved locally',
    failed: 'Save failed'
  };

  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  const guard = () =>
    !leaving && Boolean(owner?.unchanged());

  // =========================================================
  // DRAFT STATUS
  // =========================================================

  function status(state, cause) {
    if (state === 'failed') lastFailure = cause;

    indicator.dataset.state = state;

    const sync =
      state === 'saved' && active
        ? syncLabels[syncStates.get(active.id)]
        : '';

    const message =
      state === 'failed'
        ? labels.failed + ' · ' + explain(cause)
        : labels[state] + (sync ? ' · ' + sync : '');

    if (indicator.textContent !== message) {
      indicator.textContent = message;
    }
  }

  function explain(cause) {
    if (cause?.name === 'QuotaExceededError') {
      return 'Browser storage is full. Free space or delete a draft, then retry.';
    }

    if (
      [
        'DraftOwnerError',
        'DraftConflictError',
        'DraftDataError',
        'CloudDraftError'
      ].includes(cause?.name)
    ) {
      return cause.message;
    }

    return 'Browser storage or the requested artwork is unavailable. Your current edits are still in this tab.';
  }

  // =========================================================
  // CUSTOMER SESSION VERIFICATION
  // =========================================================
  // Uses the same local Express backend as the Studio catalog.
  // A failed or unauthorized response does not grant draft access.

  async function verify(_id, token) {
    try {
      const response = await fetch(SESSION_URL, {
        headers: {
          Authorization: 'Bearer ' + token
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(8000)
      });

      if (!response.ok) return '';

      const data = await response.json();

      return data.success === true
        ? String(data.user?.id ?? '')
        : '';
    } catch {
      return '';
    }
  }

  // =========================================================
  // INITIALIZE OWNER-SCOPED DRAFT STORAGE
  // =========================================================

  const ready = (async () => {
    try {
      owner = await core.identifyOwner(
        localStorage,
        verify
      );

      if (!guard()) return false;

      store = core.createStore(
        indexedDB,
        owner.key,
        { cloud: cloudEnabled }
      );

      lastId = await store.last();

      if (store.cloudSync) {
        cloud = cloudEnabled.connect(
          store.cloudSync,
          localStorage.getItem('customerToken'),
          guard,
          (id, state, cause) => {
            if (!guard()) return;

            syncStates.set(id, state);

            if (
              id === active?.id &&
              indicator.dataset.state === 'saved'
            ) {
              status('saved');
            }

            if (cause && dialog.open && !busy) {
              feedback.textContent = explain(cause);
            }

            if (
              dialog.open &&
              !busy &&
              state !== 'syncing'
            ) {
              void task(refreshList);
            }
          }
        );

        dialog.querySelector('p').textContent =
          'Designs save in this browser and sync to this customer account.';

        const retry = button(
          recover.parentElement,
          'Retry cloud sync',
          () => task(async () => {
            await cloud.sync();
            await refreshList();
          })
        );

        retry.id = 'jcnRetryCloudSync';

        window.addEventListener(
          'online',
          () => cloud.schedule()
        );

        window.addEventListener(
          'focus',
          () => cloud.schedule()
        );

        cloud.schedule();
      }

      recover.disabled = !lastId;

      return guard();
    } catch (cause) {
      status('failed', cause);
      return false;
    }
  })();

  async function access() {
    if (!await ready || !guard()) {
      throw Object.assign(
        new Error(
          'Local designs are locked until the customer session and browser storage are available.'
        ),
        { name: 'DraftOwnerError' }
      );
    }
  }

  // =========================================================
  // AUTOSAVE
  // =========================================================

  const saver = core.autosave(
    async ({ design, assets, explicit }) => {
      await access();

      const id = active?.id ?? core.newDraftId();

      try {
        const publish =
          explicit ||
          design.variants.length ||
          design.layers.front.length ||
          design.layers.back.length;

        active = await store.save(
          id,
          active?.revision ?? null,
          design,
          assets,
          design.garmentName + ' draft',
          publish
        );

        lastId = active.id;
        recover.disabled = false;
        conflict = false;

        if (cloud && active.cloud) {
          syncStates.set(
            id,
            active.cloud.conflict
              ? 'conflict'
              : 'pending'
          );

          cloud.schedule();
        }
      } catch (cause) {
        conflict =
          cause.name === 'DraftConflictError';

        throw cause;
      }
    },
    status
  );

  function capture(force = false, explicit = false) {
    const value = bridge.capture();

    if (
      !value.design.productId &&
      !value.design.layers.front.length &&
      !value.design.layers.back.length
    ) {
      return false;
    }

    const signature = JSON.stringify(value.design);

    if (force || signature !== fingerprint) {
      fingerprint = signature;

      saver.queue({
        ...value,
        explicit
      });
    }

    return true;
  }

  // =========================================================
  // AUTOSAVE EVENTS AND SESSION GUARDS
  // =========================================================

  window.addEventListener(
    'jcn:studio-draft-change',
    () => {
      if (busy || leaving) return;

      try {
        capture();
      } catch (cause) {
        status('failed', cause);
      }
    }
  );

  document.addEventListener(
    'visibilitychange',
    () => {
      if (
        document.visibilityState === 'hidden' &&
        !busy &&
        guard() &&
        saver.dirty()
      ) {
        void saver.flush();
      }
    }
  );

  window.addEventListener(
    'beforeunload',
    event => {
      if (leaving || !saver.dirty()) return;

      event.preventDefault();
      event.returnValue = '';
    }
  );

  window.addEventListener(
    'storage',
    event => {
      if (
        event.key !== null &&
        !core.sessionKeys.includes(event.key)
      ) {
        return;
      }

      if (guard()) return;

      leaving = true;
      list.replaceChildren();
      location.reload();
    }
  );

  window.addEventListener(
    'pageshow',
    event => {
      if (
        event.persisted &&
        owner &&
        !guard()
      ) {
        leaving = true;
        location.reload();
      }
    }
  );

  // =========================================================
  // UI HELPERS
  // =========================================================

  function append(parent, tag, label) {
    const element = document.createElement(tag);

    element.textContent = label;
    parent.append(element);

    return element;
  }

  function task(action) {
    if (busy) return;

    busy = true;

    dialog.setAttribute(
      'aria-busy',
      'true'
    );

    feedback.textContent = '';

    return (async () => {
      try {
        await access();
        await action();
      } catch (cause) {
        feedback.textContent = explain(cause);
      } finally {
        busy = false;
        dialog.removeAttribute('aria-busy');
      }
    })();
  }

  const button = (parent, label, fn) => {
    const element = append(
      parent,
      'button',
      label
    );

    element.type = 'button';
    element.className = 'secondary-btn';
    element.addEventListener('click', fn);

    return element;
  };

  async function checkCurrent() {
    if (!await saver.flush()) {
      throw Object.assign(
        new Error(
          'Save or free storage for the current changes before opening another design.'
        ),
        { name: 'DraftDataError' }
      );
    }

    await access();
  }

  // =========================================================
  // QUOTATION REVIEW BRIDGE
  // =========================================================
  // Reads a committed local design revision.
  // Does not enable checkout or purchase.

  bridge.readForReview = async ({
    requireCloud = false
  } = {}) => {
    if (busy) {
      throw new Error(
        'Finish the current draft operation before submitting.'
      );
    }

    await access();
    capture();
    await checkCurrent();

    if (!active) {
      throw new Error(
        'Save the design before submitting.'
      );
    }

    const expected = active;

    if (requireCloud && cloud) {
      await cloud.sync();
    }

    const saved = await store.read(expected.id);

    await access();

    if (
      saved.record.revision !== expected.revision ||
      active !== expected
    ) {
      throw new Error(
        'This draft changed while it was being read. Reopen it before submitting.'
      );
    }

    if (requireCloud && cloud) {
      if (
        saved.record.cloud?.savedLocalRevision !==
          saved.record.revision ||
        !saved.record.cloud.revision
      ) {
        throw new Error(
          'Sync this draft to your account before submitting a proof. My Designs shows its sync status.'
        );
      }

      return {
        ...saved,
        reviewRevision: saved.record.cloud.revision
      };
    }

    return {
      ...saved,
      reviewRevision: saved.record.revision
    };
  };

  // =========================================================
  // CLOUD DRAFT HYDRATION
  // =========================================================

  async function hydrate(id) {
    if (!cloud) return;

    const local = (
      await store.cloudSync.rows()
    ).find(row => row.id === id);

    if (
      local?.cloud?.savedLocalRevision !==
        local?.revision ||
      local?.deleted
    ) {
      return;
    }

    let remote;

    try {
      remote = (
        await cloud.list()
      ).find(row => row.id === id);
    } catch (cause) {
      if (!local) throw cause;

      return 'Cloud is unavailable. Opened the local copy.';
    }

    if (
      remote &&
      (
        !local ||
        remote.revision > local.cloud.revision
      )
    ) {
      try {
        await cloud.open(
          id,
          local?.revision ?? null
        );
      } catch (cause) {
        if (!local) throw cause;

        return 'The newer cloud version could not be loaded. Opened the local copy.';
      }

      syncStates.set(id, 'synced');
    } else if (local?.cloud && !remote) {
      return 'This draft is missing from the cloud. The local copy is available for recovery.';
    }
  }

  // =========================================================
  // RESTORE SAVED DESIGN
  // =========================================================

  async function openDraft(
    id,
    localOnly = false,
    expectedRevision = null
  ) {
    const cloudNotice = localOnly
      ? ''
      : await hydrate(id);

    const {
      record,
      design,
      assets
    } = await store.read(id);

    if (
      expectedRevision !== null &&
      record.revision !== expectedRevision
    ) {
      throw new Error(
        "The saved draft differs from the approved version. " +
        "Recover the exact approved version from My Designs."
      );
    }

    // A decode failure leaves the existing workspace
    // and stored versions available for recovery.

    const warnings = await bridge.restore(
      design,
      assets,
      guard
    );

    await access();

    active = record;

    fingerprint = JSON.stringify(
      bridge.capture().design
    );

    conflict = false;

    try {
      await store.activate(id);

      lastId = id;
      status('saved');
    } catch (cause) {
      status('failed', cause);
    }

    dialog.close();

    const hint = $('jcnDraftRecoveryNotice');

    hint.textContent = [
      cloudNotice,
      ...warnings
    ].filter(Boolean).join(' ') ||
      'Design recovered. Stock and price use the current preview.';

    hint.hidden = false;

    window.dispatchEvent(
      new Event('jcn:studio-draft-restored')
    );
  }

  // =========================================================
  // DRAFT NAMING
  // =========================================================

  bridge.openApprovedDraft = async (id, revision) => {

    if (busy) {
      throw new Error("Finish the current draft operation.");
    }

    if (
      !/^[0-9a-f-]{36}$/i.test(String(id || "")) ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    ) {
      throw new Error("Invalid approved draft reference.");
    }

    busy = true;

    try {
      await access();
      await checkCurrent();
      await openDraft(id, false, revision);
    } finally {
      busy = false;
    }
  };

  function askName(title, value = '') {
    $('jcnDraftNameTitle').textContent = title;
    $('jcnDraftName').value = value;

    nameDialog.returnValue = '';
    nameDialog.showModal();

    return new Promise(resolve =>
      nameDialog.addEventListener(
        'close',
        () => {
          resolve(
            nameDialog.returnValue === 'save'
              ? $('jcnDraftName').value.trim()
              : ''
          );
        },
        { once: true }
      )
    );
  }

  // =========================================================
  // DRAFT ACTIONS
  // =========================================================

  async function update(row, action, value) {
    if (cloud || action !== 'delete') {
      await checkCurrent();
    }

    if (row.remoteOnly) {
      await cloud.open(
        row.id,
        null,
        row.revision
      );

      row = (
        await store.read(row.id)
      ).record;
    }

    const expected =
      active?.id === row.id &&
      (cloud || action !== 'delete')
        ? active.revision
        : row.revision;

    const result = await store.mutate(
      row.id,
      expected,
      action,
      value
    );

    if (cloud) {
      syncStates.set(
        result?.id ?? row.id,
        result?.cloud?.conflict
          ? 'conflict'
          : 'pending'
      );

      cloud.schedule();
    }

    if (
      action === 'delete' &&
      active?.id === row.id
    ) {
      if (!cloud) {
        leaving = true;
        location.reload();
        return;
      }

      active = null;

      indicator.textContent =
        'Draft deleted locally';
    }

    if (
      action === 'restore' ||
      action === 'latest'
    ) {
      if (active?.id === row.id) {
        active = result;
      }

      await openDraft(row.id, true);
      return;
    }

    if (result?.id === active?.id) {
      active = result;
    }

    await refreshList();
  }

  // =========================================================
  // MY DESIGNS LIST
  // =========================================================

  /* ===================================================
     MY DESIGNS - VERIFIED REVIEW STATUS
  =================================================== */

  function setDraftReviewNotice(
    element,
    state,
    label
  ) {

    const colors = {
      approved: "#70e2af",
      pending: "#f2c14e",
      revision: "#ffb36b",
      rejected: "#ffaaaa",
      draft: "#aab5c6",
      loading: "#aab5c6",
      unavailable: "#aab5c6"
    };

    element.textContent = label;

    if (element.dataset) {
      element.dataset.reviewStatus = state;
    }

    if (element.style) {
      element.style.cssText =
        "display:block;" +
        "padding:9px 12px;" +
        "margin:9px 0;" +
        "border:1px solid currentColor;" +
        "border-radius:8px;" +
        "font-size:12px;" +
        "font-weight:600;" +
        "overflow-wrap:anywhere;" +
        "color:" +
        (colors[state] || colors.unavailable);
    }
  }

  /* ===================================================
     GET REVIEW OF EXACT SAVED DRAFT VERSION
  =================================================== */

  async function loadDraftReviewNotice(
    row,
    element,
    token
  ) {

    const stillCurrent = () =>
      guard() &&
      dialog.open &&
      list.contains(element) &&
      localStorage.getItem("customerToken") === token;

    if (!stillCurrent()) return;

    try {

      const response = await fetch(

        API_BASE +
        "/api/customer/studio-v2/reviews?draft_id=" +
        encodeURIComponent(row.id),

        {
          method: "GET",

          cache: "no-store",

          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/json"
          },

          signal: AbortSignal.timeout(8000)
        }
      );

      const result = await response.json();

      if (
        !response.ok ||
        result.success !== true ||
        !Array.isArray(result.reviews)
      ) {

        throw new Error(
          "Review status unavailable."
        );
      }

      if (!stillCurrent()) return;

      /* MATCH EXACT DRAFT ID AND REVISION */

      const review = result.reviews.find(
        item =>
          item.draft?.id === row.id &&
          item.draft?.revision === row.revision
      );

      if (!review) {

        const previousReview = result.reviews.some(
          item =>
            item.draft?.id === row.id &&
            item.draft?.revision < row.revision
        );

        setDraftReviewNotice(

          element,

          "draft",

          previousReview
            ? "Draft - New version requires review."
            : "Draft - No review found for this version."
        );

        return;
      }

      /* VERIFIED APPROVAL */

      if (
        review.status === "Approved" &&
        review.approved === true &&
        Number.isSafeInteger(review.revision) &&
        review.revision > 0
      ) {

        setDraftReviewNotice(

          element,

          "approved",

          "Approved - Open your design to add it to your cart."
        );

        return;
      }

      /* REVISION REQUESTED */

      if (
        review.status === "Revision Required" ||
        review.status === "Revision Requested"
      ) {

        setDraftReviewNotice(

          element,

          "revision",

          "Revision Required - " +
          (
            review.designer_notes ||
            "Check the Graphic Designer feedback."
          )
        );

        return;
      }

      /* REJECTED DESIGN */

      if (review.status === "Rejected") {

        setDraftReviewNotice(

          element,

          "rejected",

          "Rejected - " +
          (
            review.designer_notes ||
            "Check the Graphic Designer feedback."
          )
        );

        return;
      }

      /* WAITING FOR APPROVAL */

      if (
        review.status === "Pending Review" ||
        review.status === "Submitted" ||
        review.status === "In Review"
      ) {

        setDraftReviewNotice(

          element,

          "pending",

          "Pending Review - Waiting for Graphic Designer."
        );

        return;
      }

      setDraftReviewNotice(

        element,

        "unavailable",

        "Review status could not be verified."
      );

    } catch (error) {

      if (!stillCurrent()) return;

      setDraftReviewNotice(

        element,

        "unavailable",

        "Review status unavailable. Reopen My Designs to retry."
      );
    }
  }

  /* ===================================================
     LOAD REVIEW NOTICES WITH LIMITED CONCURRENCY
  =================================================== */

  async function loadDraftReviewNotices(jobs, token) {

    let index = 0;

    async function worker() {

      while (
        index < jobs.length &&
        guard() &&
        dialog.open &&
        localStorage.getItem("customerToken") === token
      ) {

        const job = jobs[index++];

        await loadDraftReviewNotice(

          job.row,

          job.element,

          token
        );
      }
    }

    await Promise.all(

      Array.from(

        {
          length: Math.min(3, jobs.length)
        },

        () => worker()
      )
    );
  }

  async function refreshList() {
    let remote = [];
    let remoteAvailable = false;

    if (cloud) {
      try {
        remote = await cloud.list();
        remoteAvailable = true;
      } catch (cause) {
        feedback.textContent =
          explain(cause) +
          ' Showing designs saved in this browser.';
      }
    }

    const rows = cloud
      ? await store.cloudSync.rows()
      : await store.list();

    const byId = new Map(
      remote.map(row => [row.id, row])
    );

    const known = new Set(
      rows.map(row => row.id)
    );

    const visible = [
      ...rows.filter(
        row =>
          !row.deleted ||
          row.cloud?.conflict ||
          syncStates.get(row.id) === 'pending'
      ),

      ...remote
        .filter(row => !known.has(row.id))
        .map(row => ({
          ...row,
          remoteOnly: true
        }))
    ];

    await access();

    lastId = await store.last();

    if (!guard()) return;

    recover.disabled = !lastId;

    importLegacy.hidden =
      owner.key !== 'guest' ||
      !localStorage.getItem(core.legacyKey);

    list.replaceChildren();

    const reviewJobs = [];

    const reviewToken =
      localStorage.getItem("customerToken");

    if (!visible.length) {
      append(
        list,
        'p',
        'No designs yet. Choose apparel or save your current design to start.'
      );
    }

    for (const row of visible) {
      const card = append(
        list,
        'article',
        ''
      );

      card.dataset.draftId = row.id;

      append(
        card,
        'h3',
        typeof row.name === 'string'
          ? row.name
          : 'Unreadable design'
      );

      const modified =
        Number.isFinite(row.modifiedAt)
          ? date.format(row.modifiedAt)
          : 'Date unavailable';

      append(card, 'p', modified);

      const reviewNotice = append(

        card,

        "p",

        ""
      );

      if (
        row.deleted ||
        row.remoteOnly ||
        row.cloud?.conflict
      ) {

        setDraftReviewNotice(

          reviewNotice,

          "unavailable",

          "Restore or synchronize this design to verify review status."
        );

      } else if (
        !reviewToken ||
        owner.key === "guest"
      ) {

        setDraftReviewNotice(

          reviewNotice,

          "draft",

          "Draft - Sign in to check review status."
        );

      } else if (
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1
      ) {

        setDraftReviewNotice(

          reviewNotice,

          "draft",

          "Draft - Save this design before requesting review."
        );

      } else {

        setDraftReviewNotice(

          reviewNotice,

          "loading",

          "Checking review status..."
        );

        reviewJobs.push({

          row,

          element: reviewNotice
        });
      }

      const changed =
        row.cloud &&
        row.cloud.savedLocalRevision < row.revision;

      const next = byId.get(row.id);

      if (cloud) {
        let info = 'Saved in this browser';

        if (row.remoteOnly) {
          info = 'Saved to your account';
        } else if (row.cloud?.conflict) {
          info = row.deleted
            ? 'Deletion conflict · cloud draft changed'
            : 'Cloud conflict · local edits are safe';
        } else if (row.deleted) {
          info = 'Deleted locally · cloud deletion pending';
        } else if (changed) {
          info =
            syncLabels[syncStates.get(row.id)] ||
            syncLabels.pending;
        } else if (
          row.cloud &&
          remoteAvailable &&
          !next
        ) {
          info =
            'Cloud draft unavailable · local recovery copy';
        } else if (
          row.cloud &&
          next?.revision > row.cloud.revision
        ) {
          info =
            'Newer version available on your account';
        } else if (row.cloud) {
          info = 'Synced to your account';
        }

        append(card, 'p', info);
      }

      const actions = append(
        card,
        'div',
        ''
      );

      actions.className = 'jcn-draft-actions';

      // Resolve cloud conflicts.
      if (row.cloud?.conflict) {
        button(
          actions,
          row.deleted
            ? 'Keep cloud draft'
            : 'Keep local changes as copy',
          () => task(async () => {
            await checkCurrent();

            const revision =
              active?.id === row.id
                ? active.revision
                : row.revision;

            const copy =
              await store.cloudSync.resolve(
                row.id,
                revision
              );

            if (active?.id === row.id) {
              active = copy;
            }

            if (copy) cloud.schedule();

            await refreshList();
          })
        );
      }

      if (row.deleted) continue;

      button(
        actions,
        'Continue Editing',
        () => task(async () => {
          await checkCurrent();
          await openDraft(row.id);
        })
      );

      button(
        actions,
        'Rename',
        () => task(async () => {
          const name = await askName(
            'Rename design',
            row.name
          );

          if (name) {
            await update(row, 'rename', name);
          }
        })
      );

      button(
        actions,
        'Duplicate',
        () => task(
          () => update(row, 'duplicate')
        )
      );

      button(
        actions,
        'Delete',
        () => task(async () => {
          const prompt =
            cloud &&
            (row.cloud || row.remoteOnly)
              ? 'Delete this design and its saved versions from your account and this browser?'
              : 'Delete this design and its saved versions from this browser?';

          if (window.confirm(prompt)) {
            await update(row, 'delete');
          }
        })
      );

      if (row.remoteOnly) continue;

      const history = append(
        card,
        'details',
        ''
      );

      append(
        history,
        'summary',
        'Versions'
      );

      button(
        history,
        'Save named version',
        () => task(async () => {
          const name = await askName(
            'Name this version'
          );

          if (name) {
            await update(
              row,
              'checkpoint',
              name
            );
          }
        })
      );

      if (row.returnVersionId) {
        button(
          history,
          'Return to latest',
          () => task(
            () => update(row, 'latest')
          )
        );
      }

      const versions = Array.isArray(row.versions)
        ? row.versions.filter(
            version =>
              typeof version?.id === 'string'
          )
        : [];

      for (const version of versions.reverse()) {
        const entry = append(
          history,
          'div',
          ''
        );

        entry.className =
          'jcn-version-entry';

        append(
          entry,
          'p',
          version.name
        );

        if (
          Number.isFinite(version.createdAt)
        ) {
          append(
            entry,
            'small',
            date.format(version.createdAt)
          );
        }

        button(
          entry,
          'Restore version',
          () => task(
            () => update(
              row,
              'restore',
              version.id
            )
          )
        );
      }
    }

    if (reviewJobs.length && reviewToken) {

      void loadDraftReviewNotices(

        reviewJobs,

        reviewToken
      );
    }
  }

  // =========================================================
  // MY DESIGNS BUTTON
  // =========================================================

  $('draftButton').addEventListener(
    'click',
    () => {
      if (!dialog.open) {
        dialog.showModal();
      }

      void task(async () => {
        if (saver.dirty()) {
          await saver.flush();
        }

        await refreshList();
      });
    }
  );

  // =========================================================
  // EXPLICIT SAVE DESIGN
  // =========================================================

  $('saveDraftButton').addEventListener(
    'click',
    async () => {
      if (busy || explicitSave) return;

      explicitSave = true;

      try {
        if (!bridge.capture().design.productId) {
          notice(
            'Choose a garment before saving.'
          );
          return;
        }

        if (conflict) {
          active = null;
          fingerprint = undefined;
        }

        if (!capture(true, true)) {
          indicator.textContent =
            'Choose apparel before saving.';
          return;
        }

        if (!await saver.flush()) {
          throw (
            lastFailure ||
            new Error('Storage unavailable')
          );
        }

        await access();

        notice(
          'Design saved successfully. Saved on this device.'
        );

        if (cloud && active) {
          cloud.schedule();
        }
      } catch (cause) {
        status('failed', cause);

        notice(
          'Unable to save your design. Please try again. ' +
          explain(cause)
        );
      } finally {
        explicitSave = false;
      }
    }
  );

  // =========================================================
  // CUSTOMER LOGOUT
  // =========================================================

  const logout = $('studioLogout');

  logout.addEventListener(
    'click',
    async () => {
      const session = core.sessionKeys.map(
        key => localStorage.getItem(key)
      );

      if (
        !window.confirm('Log out of JCN Apparel?')
      ) {
        return;
      }

      logout.disabled = true;

      try {
        if (
          !await saver.flush() &&
          !window.confirm(
            'Your latest draft changes could not be saved. Log out anyway?'
          )
        ) {
          return;
        }

        leaving = true;

        if (
          core.sessionKeys.some(
            (key, index) =>
              localStorage.getItem(key) !==
              session[index]
          )
        ) {
          location.reload();
          return;
        }

        for (
          const key of core.sessionKeys
        ) {
          localStorage.removeItem(key);
        }

        location.replace('../../index.html');
      } finally {
        logout.disabled = false;
      }
    }
  );

  // =========================================================
  // RECOVER LAST DRAFT
  // =========================================================

  recover.addEventListener(
    'click',
    () => task(async () => {
      await checkCurrent();

      if (lastId) {
        await openDraft(lastId);
      }
    })
  );

  // =========================================================
  // START NEW DRAFT
  // =========================================================

  $('jcnNewDraft').addEventListener(
    'click',
    () => task(async () => {
      await checkCurrent();

      leaving = true;
      location.reload();
    })
  );

  // =========================================================
  // IMPORT LEGACY DRAFT
  // =========================================================

  importLegacy.addEventListener(
    'click',
    () => task(async () => {
      if (owner.key !== 'guest') return;

      await checkCurrent();

      let design;

      try {
        design = core.designSnapshot(
          JSON.parse(
            localStorage.getItem(core.legacyKey)
          ),
          true
        );
      } catch {
        throw Object.assign(
          new Error(
            'The older draft could not be read. It has been kept in browser storage.'
          ),
          { name: 'DraftDataError' }
        );
      }

      const id = core.newDraftId();

      if (!guard()) return;

      await store.save(
        id,
        null,
        design,
        new Map(),
        'Imported draft'
      );

      localStorage.removeItem(
        core.legacyKey
      );

      await refreshList();

      feedback.textContent =
        'Older draft imported. Its original image files were unavailable.';
    })
  );
})();
