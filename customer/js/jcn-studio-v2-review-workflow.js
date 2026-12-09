
/* =========================================================
   JCN APPAREL PRINTING SERVICES
   STUDIO V2 — DESIGNER REVIEW WORKFLOW

   FEATURES:
   - Submit design for graphic designer review
   - Refresh designer review status
   - Validate saved draft before submission
   - Generate artwork and front/back PNG proofs
   - Display approved design pricing
   - Add approved design preview to shared cart

   SECURITY:
   - No direct checkout
   - No payment capture
   - No stock deduction
   - Approval is reverified through the backend
========================================================= */

(() => {
  'use strict';

  // =======================================================
  // CONFIGURATION
  // =======================================================

  const anchor = document.getElementById(
    'jcnV2QuoteReviewButton'
  );

  if (!anchor) return;

  const base =
    ['localhost', '127.0.0.1'].includes(location.hostname) &&
    location.port === '5500'
      ? 'http://localhost:5000'
      : '';

  // =======================================================
  // CREATE REVIEW INTERFACE
  // =======================================================

  const section = document.createElement('section');

  section.setAttribute(
    'aria-label',
    'Designer review'
  );

  section.style.cssText =
    'display:flex;' +
    'flex-wrap:wrap;' +
    'gap:10px;' +
    'align-items:center;' +
    'max-width:100%;' +
    'padding:12px 0';

  // SUBMIT BUTTON
  const submit = document.createElement('button');

  submit.type = 'button';
  submit.className = anchor.className;
  submit.textContent = 'Submit to Designer Review';

  // REFRESH BUTTON
  const refresh = document.createElement('button');

  refresh.type = 'button';
  refresh.className = anchor.className;
  refresh.textContent = 'Refresh Review Status';

  // ADD APPROVED DESIGN TO CART
  const addToCart = document.createElement('button');

  addToCart.type = 'button';
  addToCart.className = anchor.className;
  addToCart.textContent = 'Add Approved Design to Cart';

  addToCart.disabled = true;
  addToCart.hidden = true;

  addToCart.setAttribute(
    'aria-label',
    'Add approved customized design to cart'
  );

  // REVIEW STATUS MESSAGE
  const status = document.createElement('p');

  status.setAttribute('role', 'status');

  status.style.cssText =
    'flex-basis:100%;' +
    'overflow-wrap:anywhere';

  status.textContent =
    'Draft — save your design before submitting it for review.';

  // CHECKOUT INFORMATION
  const checkoutNotice = document.createElement('p');

  checkoutNotice.style.cssText =
    'flex-basis:100%;' +
    'font-size:13px;' +
    'opacity:0.8;' +
    'overflow-wrap:anywhere';

  checkoutNotice.textContent =
    'Designer-approved designs can be added to the ' +
    'shared cart as a preview. Customized checkout ' +
    'is not yet available.';

  // APPEND ELEMENTS
 
    section.append(
      submit,
      refresh,
      status,
      addToCart,
      checkoutNotice
    );


  anchor.insertAdjacentElement(
    'afterend',
    section
  );

  // =======================================================
  // WORKFLOW STATE
  // =======================================================

  let approvedCartReview = null;

  let cartAdding = false;

  let reviewBusy = false;

  // Incremented when the active draft changes.
  // Prevents stale asynchronous results from enabling
  // Add to Cart after a customer edits the design.
  let draftGeneration = 0;

  // =======================================================
  // APPROVAL STATE HELPERS
  // =======================================================

  function resetApprovedCart() {
    approvedCartReview = null;

    addToCart.disabled = true;
    addToCart.hidden = true;

    addToCart.textContent =
      'Add Approved Design to Cart';
  }

  function invalidateReview(message) {
    draftGeneration++;

    resetApprovedCart();

    status.textContent = message;
  }

  // =======================================================
  // HANDLE DESIGN CHANGES
  // =======================================================

  for (const event of [
    'jcn:studio-draft-change',
    'jcn:studio-draft-restored'
  ]) {
    window.addEventListener(event, () => {
      invalidateReview(
        'Draft — save your changes and refresh review ' +
        'status. A changed version requires a new review.'
      );
    });
  }

  // =======================================================
  // AUTHENTICATED API REQUEST
  // =======================================================

  async function request(path, body) {
    const token = localStorage.getItem(
      'customerToken'
    );

    if (!token) {
      throw new Error(
        'Sign in to submit or check a design review.'
      );
    }

    const response = await fetch(
      base + path,
      {
        method: body ? 'POST' : 'GET',

        cache: 'no-store',

        headers: {
          Authorization: `Bearer ${token}`,

          ...(
            body
              ? {
                  'Content-Type': 'application/json'
                }
              : {}
          )
        },

        ...(
          body
            ? {
                body: JSON.stringify(body)
              }
            : {}
        )
      }
    );

    const data = await response.json().catch(
      () => ({})
    );

    if (!response.ok || !data.success) {
      throw new Error(
        data.message ||
        'Review could not be confirmed. ' +
        'Refresh status before retrying.'
      );
    }

    return data;
  }

  // =======================================================
  // GET COMMITTED SAVED DESIGN
  // =======================================================

  async function savedDesign() {
    const bridge = window.JCNStudioDraftBridge;

    if (
      !bridge ||
      !window.JCNStudioDrafts
    ) {
      throw new Error(
        'Studio draft service is unavailable.'
      );
    }

    const saved = await bridge.readForReview();

    const current =
      window.JCNStudioDrafts.designSnapshot(
        bridge.capture().design
      );

    if (
      JSON.stringify(current) !==
      JSON.stringify(saved.design)
    ) {
      throw new Error(
        'The design has unsaved changes. ' +
        'Save Draft before reviewing.'
      );
    }

    return saved;
  }

  // =======================================================
  // DISPLAY REVIEW RESULT
  // =======================================================

  function show(review, revision) {
    resetApprovedCart();

    if (!review) {
      status.textContent =
        'Draft — this saved version has not been submitted.';

      return;
    }

    if (
      !review.draft ||
      review.draft.revision !== revision
    ) {
      status.textContent =
        'Draft — the saved design has changed. ' +
        'Submit this version for a new review.';

      return;
    }

    const isApproved =
      review.approved === true &&
      review.status === 'Approved' &&
      typeof review.id === 'string' &&
      Number.isSafeInteger(
        Number(review.revision)
      ) &&
      Number(review.revision) > 0;

    // Use textContent to avoid interpreting
    // designer notes as HTML.
    status.textContent =
      `${review.status} · Review ${review.id}` +

      (
        review.designer_notes
          ? ` · ${review.designer_notes}`
          : ''
      ) +

      (
        isApproved && review.approval
          ? (
              ' · Approved total before shipping: ₱' +
              Number(
                review.approval.subtotal
              ).toFixed(2)
            )
          : ''
      ) +

      (
        review.checkout_message
          ? ` · ${review.checkout_message}`
          : ''
      );

    if (!isApproved) {
      return;
    }

    // Keep the exact approved review reference.
    // This is not trusted as payment authorization.
    approvedCartReview = {
      reviewId: review.id,

      version: Number(
        review.revision
      ),

      draftId: String(
        review.draft.id || ''
      ),

      draftRevision: revision
    };

    addToCart.hidden = false;
    addToCart.disabled = false;
  }

  // =======================================================
  // PNG HELPERS
  // =======================================================

  const png = canvas =>
    new Promise((resolve, reject) => {
      canvas.toBlob(
        blob => {
          if (blob) {
            resolve(blob);
          } else {
            reject(
              new Error(
                'Unable to render PNG proof.'
              )
            );
          }
        },
        'image/png'
      );
    });

  const dataURL = blob =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        resolve(reader.result);
      };

      reader.onerror = () => {
        reject(
          new Error(
            'Artwork could not be read.'
          )
        );
      };

      reader.readAsDataURL(blob);
    });

  // =======================================================
  // PREPARE REVIEW SUBMISSION
  // =======================================================

  async function submission(saved) {
    const snapshot =
      window.JCNStudioV2DesignSnapshot
        .createSnapshot(saved);

    const images = new Map();

    const files = [];

    try {
      if (snapshot.artwork.length > 6) {
        throw new Error(
          'A review supports six original images ' +
          'plus front and back proofs.'
        );
      }

      // ---------------------------------------------------
      // ORIGINAL ARTWORK
      // ---------------------------------------------------

      for (const asset of snapshot.artwork) {
        const original = saved.assets.get(
          asset.assetId
        );

        if (!original) {
          throw new Error(
            'An artwork file is missing. ' +
            'Restore the saved artwork.'
          );
        }

        const image = await createImageBitmap(
          original
        );

        images.set(
          asset.assetId,
          image
        );

        let blob = original;

        // Normalize non-PNG artwork to PNG.
        if (original.type !== 'image/png') {
          const canvas =
            document.createElement('canvas');

          canvas.width = image.width;
          canvas.height = image.height;

          canvas
            .getContext('2d')
            .drawImage(
              image,
              0,
              0
            );

          blob = await png(canvas);
        }

        asset.mimeType = 'image/png';

        asset.byteLength = blob.size;

        files.push({
          id: asset.assetId,

          data: await dataURL(blob)
        });
      }

      // ---------------------------------------------------
      // FRONT AND BACK PROOFS
      // ---------------------------------------------------

      await document.fonts.ready;

      for (const side of [
        'front',
        'back'
      ]) {
        const canvas =
          document.createElement('canvas');

        canvas.width =
          window.JCNStudioArtwork.resolution;

        canvas.height =
          window.JCNStudioArtwork.resolution;

        const context =
          canvas.getContext('2d');

        for (
          const layer of
          snapshot.design.layers[side]
        ) {
          if (!layer.hidden) {
            window.JCNStudioArtwork.paint(
              context,

              layer,

              images.get(
                layer.assetId
              )
            );
          }
        }

        files.push({
          id: `proof-${side}`,

          data: await dataURL(
            await png(canvas)
          )
        });
      }

      // ---------------------------------------------------
      // SERVER REVIEW PAYLOAD
      // ---------------------------------------------------

      const review =
        window.JCNStudioV2ReviewPayload
          .createReviewPayload(
            snapshot,

            {
              dtf: window.JCNStudioDTF
            }
          );

      // Normalize the frontend DTF aliases.
      for (const print of review.prints) {
        snapshot.design.printing[
          print.zone
        ] = print.format;
      }

      const body = {
        review,
        snapshot,
        assets: files
      };

      // ---------------------------------------------------
      // UPLOAD SIZE LIMIT
      // ---------------------------------------------------

      const payloadBytes = new Blob([
        JSON.stringify(body)
      ]).size;

      if (
        payloadBytes >
        7 * 1024 * 1024
      ) {
        throw new Error(
          'Review upload exceeds 7 MB. ' +
          'Use smaller original artwork and ' +
          'save a new revision.'
        );
      }

      return body;

    } finally {
      // Release decoded image resources.
      for (const image of images.values()) {
        image.close();
      }
    }
  }

  // =======================================================
  // RUN REVIEW ACTION
  // =======================================================

  async function run(action) {
    if (reviewBusy || cartAdding) {
      return;
    }

    reviewBusy = true;

    submit.disabled = true;
    refresh.disabled = true;
    addToCart.disabled = true;

    const generationAtStart =
      draftGeneration;

    try {
      await action(generationAtStart);

    } catch (error) {
      if (
        generationAtStart === draftGeneration
      ) {
        resetApprovedCart();

        status.textContent =
          error.message ||
          'Review request failed.';
      }

    } finally {
      reviewBusy = false;

      submit.disabled = false;
      refresh.disabled = false;

      addToCart.disabled =
        !approvedCartReview;
    }
  }

  // =======================================================
  // REFRESH REVIEW STATUS
  // =======================================================

  refresh.addEventListener(
    'click',
    () => run(async generation => {

      resetApprovedCart();

      const saved = await savedDesign();

      const data = await request(
        '/api/customer/studio-v2/reviews' +
        '?draft_id=' +
        encodeURIComponent(
          saved.record.id
        )
      );

      if (
        generation !== draftGeneration
      ) {
        return;
      }

      const matchingReview =
        data.reviews.find(
          row =>
            row.draft?.revision ===
            saved.record.revision
        );

      show(
        matchingReview,
        saved.record.revision
      );
    })
  );

  // =======================================================
  // SUBMIT DESIGN FOR REVIEW
  // =======================================================

  submit.addEventListener(
    'click',
    () => run(async generation => {

      resetApprovedCart();

      status.textContent =
        'Preparing the saved version and ' +
        'production proofs…';

      const saved = await savedDesign();

      const body = await submission(
        saved
      );

      // ---------------------------------------------------
      // CHECK IF THE DRAFT CHANGED
      // ---------------------------------------------------

      const latest = await savedDesign();

      if (
        latest.record.id !==
          saved.record.id ||

        latest.record.revision !==
          saved.record.revision ||

        generation !== draftGeneration
      ) {
        throw new Error(
          'Draft changed while preparing proofs. ' +
          'Submit the new saved version.'
        );
      }

      // ---------------------------------------------------
      // SUBMIT TO DESIGNER
      // ---------------------------------------------------

      const data = await request(
        '/api/customer/studio-v2/reviews',

        body
      );

      if (
        generation !== draftGeneration
      ) {
        return;
      }

      show(
        data.review,
        saved.record.revision
      );
    })
  );

  // =======================================================
  // ADD APPROVED DESIGN TO SHARED CUSTOMER CART
  // =======================================================

  addToCart.addEventListener(
    'click',
    async () => {

      if (
        cartAdding ||
        reviewBusy ||
        !approvedCartReview
      ) {
        return;
      }

      const adapter =
        window.JCNStudioV2Cart;

      if (
        typeof adapter?.addApprovedReview !==
        'function'
      ) {
        status.textContent =
          'Studio V2 Cart Adapter is unavailable. ' +
          'Refresh the page.';

        return;
      }

      const selectedReview = {
        ...approvedCartReview
      };

      const generationAtStart =
        draftGeneration;

      cartAdding = true;

      addToCart.disabled = true;
      submit.disabled = true;
      refresh.disabled = true;

      addToCart.textContent =
        'Verifying Approved Design...';

      try {
        // Revalidate the committed draft immediately
        // before using the approved reference.
        const saved = await savedDesign();

        if (
          generationAtStart !==
            draftGeneration ||

          !approvedCartReview ||

          approvedCartReview.reviewId !==
            selectedReview.reviewId ||

          saved.record.id !==
            selectedReview.draftId ||

          saved.record.revision !==
            selectedReview.draftRevision
        ) {
          throw new Error(
            'The saved design has changed. ' +
            'Refresh the designer review status.'
          );
        }

        // The backend re-verifies the approval,
        // production snapshot and price.
        const result =
          await adapter.addApprovedReview({
            reviewId:
              selectedReview.reviewId,

            version:
              selectedReview.version
          });

        if (
          generationAtStart !==
            draftGeneration
        ) {
          status.textContent =
            'The design changed while adding to cart. ' +
            'Refresh the review status.';

          return;
        }

        status.textContent =
          result.message ||
          'Approved design added to cart preview.';

        addToCart.textContent =
          'Added to Cart Preview';

      } catch (error) {
        if (
          generationAtStart ===
          draftGeneration
        ) {
          status.textContent =
            error.message ||
            'Could not add approved design.';

          addToCart.textContent =
            'Add Approved Design to Cart';
        }

      } finally {
        cartAdding = false;

        submit.disabled = false;
        refresh.disabled = false;

        addToCart.disabled =
          !approvedCartReview;

        if (!approvedCartReview) {
          addToCart.hidden = true;
        }
      }
    }
  );

})();
