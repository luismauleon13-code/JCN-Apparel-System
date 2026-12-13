'use strict';

/* =========================================================
   JCN STUDIO V2
   NOTIFICATION ISOLATION REGRESSION TESTS

   - Verify notification environment restrictions
   - Preserve customer authentication
   - Preserve graphic designer authorization
   - Prevent real notifications during main-local testing
   - Verify mocked submission and review operations
========================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* =========================================================
   01. LOAD SOURCE FILES
========================================================= */

const designer = fs.readFileSync(
  path.join(
    __dirname,
    '../backend/routes/graphic-designer-routes.js'
  ),
  'utf8'
);

const customer = fs.readFileSync(
  path.join(
    __dirname,
    '../backend/routes/jcn-studio-v2-workflow.js'
  ),
  'utf8'
);

/* =========================================================
   02. DESIGNER NOTIFICATION ENVIRONMENT GUARD
========================================================= */

test(
  'designer notifications are guarded in main-local',
  () => {

    assert.match(
      designer,
      /if\s*\(\s*env\.JCN_STUDIO_V2_REVIEW_ENV\s*!==\s*['"]main-local['"]\s*\)\s*\{\s*await notifyDesignReview\(row,\s*data\)/
    );

  }
);

/* =========================================================
   03. CUSTOMER SUBMISSION NOTIFICATION GUARD
========================================================= */

test(
  'customer submission notifications are guarded',
  () => {

    assert.match(
      customer,
      /if\s*\(\s*env\.JCN_STUDIO_V2_REVIEW_ENV\s*!==\s*['"]main-local['"]\s*&&\s*notificationService\?\.safely\s*\)/
    );

  }
);

/* =========================================================
   04. GRAPHIC DESIGNER ROLE AUTHORIZATION
========================================================= */

test(
  'designer review requires Graphic Designer or Admin authorization',
  () => {

    assert.match(
      designer,
      /const staffAuth\s*=\s*\[\s*verifyStaffToken\s*,\s*allowRoles\(\s*["']graphic_designer["']\s*,\s*["']admin["']\s*\)\s*\]/
    );

  }
);

/* =========================================================
   05. GUARDED NOTIFICATION CALLS
========================================================= */

test(
  'Studio V2 notifications remain inside guarded calls',
  () => {

    assert.match(
      designer,
      /await notifyDesignReview\(row,\s*data\)/
    );

    assert.match(
      customer,
      /await notificationService\.notifyCustomer\(/
    );

    assert.match(
      customer,
      /await notificationService\.notifyStaffByRole\(/
    );

  }
);

/* =========================================================
   06. LOAD TEST HARNESS
========================================================= */

const {
  harness,
  fixture,
  D,
  R,
  P
} = require('./helpers/studio-route-harness.cjs');

const registerWorkflow = require(
  '../backend/routes/jcn-studio-v2-workflow'
);

const {
  PNG
} = require('pngjs');

/* =========================================================
   07. CREATE VALID MOCK DESIGN SUBMISSION
========================================================= */

function submission() {

  const row = fixture();

  const variants =
    row.design_data.variants;

  const png =
    'data:image/png;base64,' +
    PNG.sync.write(
      new PNG({
        width: 2,
        height: 2
      })
    ).toString('base64');

  return {

    review: {

      source: 'studio-v2',

      product_id: P,

      local_draft: {

        id: D,

        revision: 1

      },

      variants,

      prints: row.design_data.prints

    },

    snapshot: {

      version: 1,

      source: 'studio-v2',

      purchasable: false,

      checkoutReady: false,

      localDraft: {

        id: D,

        revision: 1,

        reviewRevision: 1

      },

      garment: {

        productId: P,

        modelId: 'jcn-classic-regular-tee-v1',

        totalQuantity: 2,

        variants

      },

      artwork: [],

      design: {

        printing: {

          front: 'a4_8_2x11_6',

          back: null

        },

        history: {

          undo: [],

          redo: []

        },

        layers: {

          back: [],

          front: [

            {

              id: 1,

              side: 'front',

              kind: 'text',

              text: 'Fixture',

              font: 'Arial',

              color: '#000000',

              x: 50,

              y: 50,

              scale: 100,

              rotate: 0,

              opacity: 100,

              hidden: false,

              locked: false

            }

          ]

        }

      }

    },

    assets: [

      {

        id: 'proof-front',

        data: png

      },

      {

        id: 'proof-back',

        data: png

      }

    ]

  };

}

/* =========================================================
   08. MOCK STAGING ENVIRONMENT
========================================================= */

function staging(h) {

  h.env.SUPABASE_URL =
    'https://zyjjnskkwiittzrjlode.supabase.co';

  h.env.JCN_STUDIO_V2_STAGING_SUPABASE_URL =
    h.env.SUPABASE_URL;

}

/* =========================================================
   09. CUSTOMER SUBMISSION NOTIFICATION ISOLATION

   Main-local:
   - Mock upload succeeds
   - Mock persistence succeeds
   - No notifications

   Staging:
   - Mock upload succeeds
   - Mock persistence succeeds
   - Expected notifications
========================================================= */

test(
  'main-local customer submission suppresses notifications even after a mocked successful persistence',
  async () => {

    for (
      const mode of [
        'main-local',
        'staging'
      ]
    ) {

      const h = harness({
        mode
      });

      if (mode === 'staging') {

        staging(h);

      }

      let uploads = 0;

      let commits = 0;

      registerWorkflow({

        app: h.app,

        supabase: h.supabase,

        env: h.env,

        verifyCustomerToken:
          h.auth.verifyCustomerToken,

        notificationService:
          h.notificationService,

        wiringFactory: () => ({

          uploadArtwork: async () => {

            uploads++;

          },

          repository: {

            createSubmission: async () => {

              commits++;

              return {

                id: R,

                status: 'Submitted'

              };

            }

          }

        })

      });

      /*
       * Exercise below the outer guard using
       * entirely mocked stores.
       *
       * This verifies the inner notification
       * guard independently.
       */

      const r = await h.call(

        'POST /api/customer/studio-v2/reviews',

        {

          bearer: h.token('customer'),

          body: submission()

        }

      );

      assert.equal(
        r.code,
        201
      );

      assert.equal(
        uploads,
        1
      );

      assert.equal(
        commits,
        1
      );

      assert.equal(

        h.state.notifications.length,

        mode === 'main-local'
          ? 0
          : 3

      );

      assert.equal(
        h.state.writes.length,
        0
      );

    }

  }
);

/* =========================================================
   10. DESIGNER REVIEW NOTIFICATION ISOLATION

   Main-local:
   - Review update succeeds
   - No notifications

   Staging:
   - Review update succeeds
   - Expected notifications
========================================================= */

test(
  'main-local designer PATCH suppresses notifications after mocked review commit; normal staging still notifies',
  async () => {

    for (
      const mode of [
        'main-local',
        'staging'
      ]
    ) {

      const h = harness({

        mode,

        stubApproval: true

      });

      if (mode === 'staging') {

        staging(h);

      }

      const r = await h.call(

        'PATCH /api/graphic-designer/requests/:id',

        {

          body: {

            status: 'In Review',

            revision: 0,

            designer_notes: 'Fixture review',

            design_data: {}

          }

        }

      );

      assert.equal(
        r.code,
        200
      );

      assert.equal(
        h.state.approvalCalls,
        1
      );

      assert.equal(
        h.state.writes.length,
        1
      );

      assert.equal(

        h.state.notifications.length,

        mode === 'main-local'
          ? 0
          : 2

      );

    }

  }
);

/* =========================================================
   11. LEGACY CUSTOMER DESIGN SUBMISSION

   Existing legacy customization must also
   suppress notifications during main-local testing.
========================================================= */

test(
  'legacy customer submission also suppresses both recipient types during main-local',
  async () => {

    const h = harness({

      rows: []

    });

    const r = await h.call(

      'POST /api/customer/design-requests',

      {

        bearer: h.token('customer'),

        body: {

          apparel_type: 'T-Shirt',

          apparel_size: 'M',

          apparel_color: 'White',

          design_data: {

            source: 'legacy'

          }

        }

      }

    );

    assert.equal(
      r.code,
      201
    );

    assert.equal(
      h.state.writes.length,
      1
    );

    assert.equal(
      h.state.notifications.length,
      0
    );

  }
);

/* =========================================================
   12. MAIN-LOCAL OUTER SAFETY GUARD

   The protected default configuration must block
   submission before artwork upload or persistence.
========================================================= */

test(
  'main-local outer guard stops customer submission before the mocked storage or persistence boundary',
  async () => {

    const h = harness();

    let calls = 0;

    registerWorkflow({

      app: h.app,

      supabase: h.supabase,

      env: h.env,

      verifyCustomerToken:
        h.auth.verifyCustomerToken,

      notificationService:
        h.notificationService,

      wiringFactory: () => {

        calls++;

        throw new Error(
          'Must not be reached'
        );

      }

    });

    const r = await h.call(

      'POST /api/customer/studio-v2/reviews',

      {

        bearer: h.token('customer'),

        body: submission(),

        guard: true

      }

    );

    assert.equal(
      r.code,
      503
    );

    assert.equal(
      calls,
      0
    );

    assert.equal(
      h.state.notifications.length,
      0
    );

    assert.equal(
      h.state.writes.length,
      0
    );

  }
);