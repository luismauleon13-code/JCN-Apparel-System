
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  pages,
  render
} = require('../scripts/prepare-admin-operations.cjs');

const root = path.resolve(__dirname, '..');

const read = file =>
  fs.readFileSync(
    path.join(root, file),
    'utf8'
  ).replace(/\r\n/g, '\n');

const sessionCode =
  read('admin/js/admin-operations-session.js');


/* ======================================================
   01. TEST ACCOUNT FIXTURES
====================================================== */

const admin = {

  id: 'admin-1',
  username: 'owner',
  full_name: 'Actual Administrator',
  role: 'admin',
  status: 'active'

};

const staff = {

  id: 'staff-1',
  username: 'staff',
  role: 'cashier',
  status: 'active'

};


/* ======================================================
   02. SIMULATED SESSION ENVIRONMENT
====================================================== */

function session({

  initial = {

    adminToken: 'admin-jwt',
    staffToken: 'admin-jwt',
    adminUser: JSON.stringify(admin),
    staffUser: JSON.stringify(admin)

  },

  response = {

    status: 200,
    ok: true,

    json: async () => ({

      success: true,
      user: admin

    })

  },

  request

} = {}) {

  const store =
    new Map(Object.entries(initial));

  const events = {};
  const redirects = [];
  const calls = [];

  const dataset = {

    jcnAdminOperations: 'pending'

  };

  const window = {

    location: {

      replace: url => redirects.push(url)

    },

    addEventListener: (key, fn) => {

      events[key] = fn;

    }

  };

  const localStorage = {

    getItem: key => store.get(key) ?? null,

    setItem: (key, value) => store.set(key, value),

    removeItem: key => store.delete(key)

  };

  vm.runInNewContext(sessionCode, {

    window,

    document: {

      addEventListener: (key, fn) => { events[key] = fn; },

      documentElement: {

        dataset

      }

    },

    localStorage,
    AbortSignal,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},

    fetch: async (url, opts) => {

      calls.push({ url, opts });

      return request
        ? request()
        : response;

    }

  });

  return {

    store,
    events,
    redirects,
    calls,
    dataset,

    api: window.JCNAdminOperations

  };

}


/* ======================================================
   TEST 01. ADMIN NAVIGATION
====================================================== */

test(
  'All existing Admin navigation pages expose six operational functions',
  () => {

    const adminPages = [

      'admin-dashboard',
      'manage-user',
      'manage-staff',
      'announcement',
      'reports',
      'settings'

    ];

    const links = [

      'cashier.html',
      'cashier.html?view=records',
      'products.html',
      'preparation.html',
      'stock.html',
      'design.html'

    ];

    for (const page of adminPages) {

      const source =
        read(`admin/html/${page}.html`);

      for (const link of links) {

        assert.ok(

          source.includes(
            `href="admin-operations-${link}"`
          ),

          `${page} missing ${link}`

        );

      }

    }

  }
);


/* ======================================================
   TEST 02. NATIVE ADMIN OPERATIONAL PAGES
====================================================== */

test(
  'Five native operational views reuse existing staff modules',
  () => {

    assert.equal(pages.length, 5);

    for (const args of pages) {

      const [folder, name, key] = args;

      const html = read(
        `admin/html/admin-operations-${key}.html`
      );

      assert.equal(
        html,
        render(...args)
      );

      assert.ok(

        html.includes(
          `src="/${folder}/js/${name}.js`
        )

      );

      assert.ok(

        html.includes(
          'data-jcn-admin-operations="pending"'
        )

      );

      assert.ok(

        html.includes(
          '/admin/js/admin-operations-session.js'
        )

      );

      assert.ok(

        html.includes(
          'aria-label="Admin menu"'
        )

      );

      assert.ok(

        html.includes(
          '/admin/html/admin-dashboard.html'
        )

      );

      assert.doesNotMatch(

        html,

        /<iframe\b|global-staff-presence\.js|jcn-studio-v2-bulk-staff-preview\.js/i

      );

      assert.equal(html, read(`public/admin/html/admin-operations-${key}.html`));
      for (const asset of [
        '/admin/css/admin-theme.css', '/admin/js/admin-theme.js',
        '/admin/css/jcn-unified-sidebar.css', '/admin/js/jcn-unified-sidebar.js',
        '/shared/jcn-management-polish.css', '/shared/js/jcn-management-dialogs.js'
      ]) {
        assert.equal(html.split(asset).length, 2, `Expected one copy of ${asset} on ${key}`);
      }
      assert.doesNotMatch(html, /jcn-staff-workspace\.js|jcn-smart-support-portal\.js|portal=staff/);
      assert.match(html, /id="jcnSupportPortalLinks" hidden/);
      assert.match(html, /id="jcnStaffSupportLink" href="\/shared\/jcn-smart-support-staff\.html\?jcnSmartSupport=1&amp;portal=admin"/);
      if (key === 'cashier') assert.match(html, /<option value="Partially Paid">Partially Paid<\/option>/);

      const original = read(
        `${folder}/html/${name}.html`
      );

      assert.doesNotMatch(

        original,

        /data-jcn-admin-operations/

      );

      for (
        const match of original.matchAll(
          /\bid="([^"]+)"/g
        )
      ) {

        assert.ok(

          html.includes(
            `id="${match[1]}"`
          ),

          `Missing original control ${match[1]}`

        );

      }

    }

    const cashier = read(
      'admin/html/admin-operations-cashier.html'
    );

    assert.match(
      cashier,
      /data-view="orders"/
    );

    assert.match(
      cashier,
      /data-view="records"/
    );

    const stock = read(
      'admin/html/admin-operations-stock.html'
    );

    assert.match(
      stock,
      /jcn-variant-history-ui\.js/
    );

  }
);


/* ======================================================
   TEST 03. GRAPHIC DESIGNER BACKEND AUTHORIZATION
====================================================== */

test(
  'Designer routes allow Admin and Graphic Designer only',
  () => {

    const source = read('server.js');

    const start =
      source.indexOf('function allowRoles(');

    assert.ok(start >= 0);

    const end =
      source.indexOf('\n}', start) + 2;

    const routes = read(
      'backend/routes/graphic-designer-routes.js'
    );

    const declaration = routes.match(

      /const staffAuth = \[\s*verifyStaffToken,\s*allowRoles\(([^)]+)\)\s*\]/

    );

    assert.ok(declaration);

    assert.equal(

      (routes.match(/\.\.\.staffAuth/g) || []).length,

      4

    );

    const guard = vm.runInNewContext(

      source.slice(start, end) +

      `\nallowRoles(${declaration[1]})`

    );

    const roles = [

      ['admin', true],
      ['graphic_designer', true],
      ['cashier', false],
      ['inventory_staff', false],
      ['customer', false],
      [undefined, false]

    ];

    for (const [role, allowed] of roles) {

      let next = false;
      let code = null;

      guard(

        role
          ? { staff: { role } }
          : {},

        {

          status(number) {

            code = number;

            return this;

          },

          json() {

            return this;

          }

        },

        () => next = true

      );

      assert.equal(next, allowed);

      assert.equal(

        code,

        allowed
          ? null
          : role
            ? 403
            : 401

      );

    }

    assert.match(

      routes,

      /assigned_designer:\s*String\(designer\)/

    );

    assert.match(

      read(
        'backend/services/jcn-studio-v2-approval.js'
      ),

      /approved_by:staff\.id/

    );

  }
);


/* ======================================================
   TEST 04. ADMIN SESSION API AUTHORIZATION
====================================================== */

test(
  'Admin session API requires verified Admin authorization',
  () => {

    const source = read('server.js');

    const start = source.indexOf(

      'app.use("/api/admin",'

    );

    const end = source.indexOf(

      'app.get("/api/admin/session"',

      start

    );

    assert.ok(

      start >= 0 && end > start

    );

    assert.match(

      source.slice(start, end),

      /verifyStaffToken\(req, res, \(\) => \{\s*return allowRoles\("admin"\)/

    );

  }
);


/* ======================================================
   TEST 05. VALID ADMINISTRATOR SESSION
====================================================== */

test(
  'Valid Administrator is verified before operations are enabled',
  async () => {

    const s = session({

      initial: {

        adminToken: 'admin-jwt'

      }

    });

    assert.equal(
      await s.api.ready,
      true
    );

    assert.equal(

      s.dataset.jcnAdminOperations,

      'ready'

    );

    assert.equal(

      s.calls[0].url,

      '/api/admin/session'

    );

    assert.equal(

      s.calls[0].opts.headers.Authorization,

      'Bearer admin-jwt'

    );

    assert.equal(

      s.store.get('staffToken'),

      'admin-jwt'

    );

    assert.deepEqual(

      JSON.parse(
        s.store.get('staffUser')
      ),

      admin

    );

  }
);


/* ======================================================
   TEST 06. MISSING OR MISMATCHED SESSION
====================================================== */

test(
  'Missing or mismatched session cannot access Admin operations',
  async () => {

    const fixtures = [

      {

        staffToken: 'staff-jwt',

        staffUser: JSON.stringify(staff)

      },

      {

        adminToken: 'admin-jwt',

        staffToken: 'staff-jwt'

      }

    ];

    for (const initial of fixtures) {

      const s = session({ initial });

      assert.equal(

        await s.api.ready,

        false

      );

      assert.equal(

        s.calls.length,

        0

      );

      assert.equal(

        s.redirects.length,

        1

      );

      assert.equal(

        s.store.get('staffToken'),

        'staff-jwt'

      );

    }

  }
);


/* ======================================================
   TEST 07. UNAUTHORIZED OR INACTIVE ADMIN
====================================================== */

test(
  'Rejected, forged or inactive accounts cannot open Admin operations',
  async () => {

    const fixtures = [

      {

        status: 401,
        ok: false

      },

      {

        status: 403,
        ok: false

      },

      {

        status: 200,
        ok: true,

        json: async () => ({

          success: true,
          user: staff

        })

      },

      {

        status: 200,
        ok: true,

        json: async () => ({

          success: true,

          user: {

            ...admin,

            status: 'inactive'

          }

        })

      }

    ];

    for (const response of fixtures) {

      const s = session({ response });

      assert.equal(

        await s.api.ready,

        false

      );

      assert.notEqual(

        s.dataset.jcnAdminOperations,

        'ready'

      );

      assert.equal(

        s.redirects.length,

        1

      );

    }

  }
);


/* ======================================================
   TEST 08. SERVER UNAVAILABLE
====================================================== */

test(
  'Server unavailable cannot unlock Admin operations',
  async () => {

    const s = session({

      response: {

        status: 503,

        ok: false

      }

    });

    assert.equal(

      await s.api.ready,

      false

    );

    assert.equal(

      s.dataset.jcnAdminOperations,

      'unavailable'

    );

    assert.equal(

      s.store.get('adminToken'),

      'admin-jwt'

    );

    assert.equal(

      s.redirects.length,

      0

    );

  }
);


/* ======================================================
   TEST 09. ADMIN LOGOUT
====================================================== */

test(
  'Admin logout clears management session and preserves Customer session',
  async () => {

    const s = session({

      initial: {

        adminToken: 'admin-jwt',

        staffToken: 'admin-jwt',

        adminUser: JSON.stringify(admin),

        admin: 'legacy',

        staffUser: JSON.stringify(admin),

        customerToken: 'customer-jwt'

      }

    });

    assert.equal(

      await s.api.ready,

      true

    );

    s.api.logout();

    assert.equal(

      s.redirects.length,

      1

    );

    const keys = [

      'adminToken',

      'adminUser',

      'admin',

      'staffToken',

      'staffUser'

    ];

    for (const key of keys) {

      assert.equal(

        s.store.has(key),

        false

      );

    }

    assert.equal(

      s.store.get('customerToken'),

      'customer-jwt'

    );

  }
);


/* ======================================================
   TEST 10. CROSS-TAB ACCOUNT PROTECTION
====================================================== */

test(
  'Changing accounts closes old Admin operations without deleting new session',
  async () => {

    const s = session();

    assert.equal(

      await s.api.ready,

      true

    );

    s.store.delete('adminToken');

    s.store.set(

      'staffToken',

      'staff-jwt'

    );

    s.store.set(

      'staffUser',

      JSON.stringify(staff)

    );

    s.events.storage({

      key: 'staffToken'

    });

    assert.equal(

      s.redirects.length,

      1

    );

    s.api.logout();

    assert.equal(

      s.store.get('staffToken'),

      'staff-jwt'

    );

  }
);


/* ======================================================
   TEST 11. SESSION VERIFICATION RACE CONDITION
====================================================== */

test(
  'Pending verification cannot restore stale Administrator credentials',
  async () => {

    let resolve;

    const s = session({

      request: () => new Promise(r => {

        resolve = r;

      })

    });

    s.store.delete('adminToken');

    s.store.set(

      'staffToken',

      'staff-jwt'

    );

    resolve({

      status: 200,

      ok: true,

      json: async () => ({

        success: true,

        user: admin

      })

    });

    assert.equal(

      await s.api.ready,

      false

    );

    assert.equal(

      s.store.get('staffToken'),

      'staff-jwt'

    );

  }
);


/* ======================================================
   TEST 12. SHARED STAFF MODULE COMPATIBILITY
====================================================== */

test(
  'Shared modules wait for verified Admin session on native Admin pages',
  () => {

    const files = [

      'Cashier/js/cashier-dashboard.js',

      'Inventory/js/inventory-product.js',

      'Inventory/js/order-preparation.js',

      'Inventory/js/stock-history.js',

      'graphic-designer/js/designer-dashboard.js',

      'shared/js/jcn-variant-history-ui.js'

    ];

    for (const file of files) {

      assert.match(

        read(file),

        /document\.documentElement\?\.hasAttribute\?\.\(\s*"data-jcn-admin-operations"\s*\)[\s\S]*?await window\.JCNAdminOperations\?\.ready/,

        `${file} missing Admin session verification`

      );

    }

    assert.match(

      read(
        'graphic-designer/js/designer-dashboard.js'
      ),

      /\[\s*"graphic_designer"\s*,\s*"admin"\s*\]\.includes\(role\)/

    );

  }
);
