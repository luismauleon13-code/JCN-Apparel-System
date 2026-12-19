
'use strict';

/* ======================================================
   JCN APPAREL PRINTING SERVICES
   ADMIN OPERATIONS PREPARATION
====================================================== */

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');


/* ======================================================
   01. OPERATIONAL MODULES
====================================================== */

const pages = [

  [
    'Cashier',
    'cashier-dashboard',
    'cashier',
    'Orders & Payments'
  ],

  [
    'Inventory',
    'inventory-product',
    'products',
    'Manage Products'
  ],

  [
    'Inventory',
    'order-preparation',
    'preparation',
    'Order Preparation'
  ],

  [
    'Inventory',
    'stock-history',
    'stock',
    'Stock History'
  ],

  [
    'graphic-designer',
    'designer-dashboard',
    'design',
    'Design Requests'
  ]

];


/* ======================================================
   02. ADMIN NAVIGATION CONFIGURATION
====================================================== */

const menu = [

  ['Administration', [

    [
      'admin-dashboard.html',
      'chart-line',
      'Overview'
    ],

    [
      'manage-user.html',
      'users',
      'Manage Customers'
    ],

    [
      'manage-staff.html',
      'user-tie',
      'Manage Staff'
    ]

  ]],

  ['Cashier operations', [

    [
      'admin-operations-cashier.html',
      'wallet',
      'Orders &amp; Payments',
      'orders'
    ],

    [
      'admin-operations-cashier.html?view=records',
      'receipt',
      'Payment Records',
      'records'
    ]

  ]],

  ['Inventory operations', [

    [
      'admin-operations-products.html',
      'shirt',
      'Manage Products'
    ],

    [
      'admin-operations-preparation.html',
      'box-open',
      'Order Preparation'
    ],

    [
      'admin-operations-stock.html',
      'clock-rotate-left',
      'Stock History'
    ]

  ]],

  ['Design operations', [

    [
      'admin-operations-design.html',
      'palette',
      'Design Requests'
    ]

  ]],

  ['General management', [

    [
      'announcement.html',
      'bullhorn',
      'Announcements'
    ],

    [
      'reports.html',
      'file-lines',
      'Reports'
    ],

    [
      'admin-dashboard.html?view=reviews',
      'star',
      'Product Reviews'
    ],

    [
      'settings.html',
      'gear',
      'Settings'
    ]

  ]]

];


/* ======================================================
   03. GENERATE ADMIN NAVIGATION
====================================================== */

function navigation(key) {

  return (
    '<nav class="jcn-admin-operation-nav" aria-label="Admin menu">\n' +

    menu.map(([group, items]) =>

      `  <div class="jcn-admin-nav-heading">${group}</div>\n` +

      items.map(([href, icon, label, view]) => {

        const content =
          `<i class="fa-solid fa-${icon}" aria-hidden="true"></i>` +
          `<span>${label}</span>`;

        if (key === 'cashier' && view) {

          return (
            `  <button type="button" ` +
            `class="nav-button${view === 'orders' ? ' active' : ''}" ` +
            `data-view="${view}">${content}</button>`
          );

        }

        const active =
          href === `admin-operations-${key}.html`;

        return (
          `  <a href="/admin/html/${href}"` +
          `${active ? ' class="active" aria-current="page"' : ''}>` +
          `${content}</a>`
        );

      }).join('\n')

    ).join('\n') +

    `
  <div id="jcnSupportPortalLinks" hidden>
    <div class="jcn-admin-nav-heading">Customer support</div>
    <a id="jcnStaffSupportLink" href="/shared/jcn-smart-support-staff.html?jcnSmartSupport=1&amp;portal=admin"><i class="fa-solid fa-headset" aria-hidden="true"></i><span>Smart Support</span></a>
    <a href="/shared/jcn-smart-support-settings.html?jcnSmartSupport=1"><i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Support Settings</span></a>
  </div>
</nav>`

  );

}


/* ======================================================
   04. GENERATE ADMIN OPERATIONAL PAGE
====================================================== */

function render(folder, name, key, title) {

  let html = fs.readFileSync(

    path.join(
      root,
      folder,
      'html',
      name + '.html'
    ),

    'utf8'

  ).replace(/\r\n/g, '\n');


  /* RESOLVE EXISTING CSS AND JAVASCRIPT */

  html = html.replace(

    /\b(src|href)="\.\.\/(css|js)\//g,

    `$1="/${folder}/$2/`

  );


  /* REMOVE STAFF-SPECIFIC PRESENCE SCRIPT */

  html = html.replace(

    /<script\b[^>]*src="[^"\n]*global-staff-presence\.js[^"\n]*"[^>]*>\s*<\/script>/g,

    ''

  );


  /* REMOVE STAFF-SPECIFIC BULK PREVIEW SCRIPTS */

  html = html.replace(

    /<script\b[^>]*src="[^"\n]*jcn-studio-v2-bulk-staff-(?:view|preview)\.js[^"\n]*"[^>]*>\s*<\/script>/g,

    ''

  );


  // The admin sidebar owns support navigation and its local visibility gate.
  // Drop staff-only bootstraps and include shared assets once, in admin order.
  html = html
    .replace(/^[ \t]*<!-- JCN SUPPORT PORTAL INTEGRATION -->[ \t]*\n/gm, '')
    .replace(/^[ \t]*<script\b[^>]*src="[^"]*\/(?:jcn-staff-workspace|jcn-smart-support-portal|jcn-management-dialogs)\.js(?:\?[^"]*)?"[^>]*><\/script>[ \t]*\n/gm, '')
    .replace(/^[ \t]*<link\b[^>]*href="[^"]*\/(?:jcn-unified-sidebar|jcn-management-polish)\.css(?:\?[^"]*)?"[^>]*>[ \t]*\n/gm, '')
    .replace(/^[ \t]+$/gm, '');

  /* ENABLE ADMIN SESSION GATE */

  html = html.replace(

    /<html\b([^>]*)>/i,

    '<html$1 data-jcn-admin-operations="pending">'

  );


  /* UPDATE PAGE TITLE */

  html = html.replace(

    /<title>[\s\S]*?<\/title>/i,

    `<title>${title.replace('&', '&amp;')} | JCN Admin</title>`

  );


  /* ADD ADMIN STYLES AND SESSION VERIFICATION */

  html = html.replace(

    '</head>',

    `  <link rel="stylesheet" href="/admin/css/admin-theme.css">
  <link rel="stylesheet" href="/admin/css/admin-operations.css">
  <script src="/admin/js/admin-theme.js"></script>
  <script src="/admin/js/admin-operations-session.js"></script>
  <link rel="stylesheet" href="/admin/css/jcn-unified-sidebar.css">
  <script defer src="/admin/js/jcn-unified-sidebar.js"></script>
  <link rel="stylesheet" href="/shared/jcn-management-polish.css?v=1">
<script defer src="/shared/js/jcn-management-dialogs.js?v=1"></script>
</head>`

  );


  /* ADD ADMIN ACCESS VERIFICATION SCREEN */

  html = html.replace(

    /<body\b[^>]*>/i,

    m => m +

    `
  <section id="jcnAdminOperationsGate" role="status"><p class="pending">Verifying Administrator access…</p><div class="unavailable"><p>Unable to verify Administrator access. Please reload or sign in again.</p><a href="/admin/html/admin-login.html">Return to sign in</a></div><noscript>JavaScript is required for Administrator access.</noscript></section>`

  );


  /* REPLACE STAFF NAVIGATION */

  html = html.replace(

    /<nav\b[^>]*>[\s\S]*?<\/nav>/i,

    navigation(key)

  );


  /* UPDATE HOME NAVIGATION */

  html = html.replace(

    /href="cashier-dashboard\.html"/g,

    'href="/admin/html/admin-dashboard.html"'

  );


  /* UPDATE PORTAL LABELS */

  html = html.replace(

    /<small>\s*(?:Cashier Portal|Graphic Designer Portal|Inventory Staff)\s*<\/small>/g,

    '<small>Administrator</small>'

  );


  /* UPDATE MENU HEADINGS */

  html = html

    .replace(/\bInventory Menu\b/g, 'Admin Menu')

    .replace(/\bWORKSPACE\b/g, 'ADMIN WORKSPACE');


  /* UPDATE ACCOUNT LABEL */

  html = html.replace(

    /<small>\s*Signed in as\s*<\/small>/g,

    '<small>Signed in as Administrator</small>'

  );


  /* UPDATE ADMINISTRATOR NAME PLACEHOLDER */

  html = html.replace(

    /(<span\b[^>]*id="inventoryStaffName"[^>]*>)\s*Inventory Staff\s*(<\/span>)/g,

    '$1Administrator$2'

  );


  /* RETURN GENERATED HTML */

  return (
    '<!-- Generated by scripts/prepare-admin-operations.cjs from the shared staff module. -->\n' +
    html
  );

}


/* ======================================================
   05. PREPARE ALL ADMIN OPERATIONAL PAGES
====================================================== */

function prepare() {

  for (const p of pages) {

    fs.writeFileSync(

      path.join(

        root,

        'admin',

        'html',

        `admin-operations-${p[2]}.html`

      ),

      render(...p)

    );

  }

}


/* ======================================================
   06. EXECUTE PREPARATION
====================================================== */

if (require.main === module) {

  prepare();

  console.log(

    'Five native Admin operational views prepared.'

  );

}


/* ======================================================
   07. EXPORT FOR INTEGRATION TESTING
====================================================== */

module.exports = {

  pages,

  render,

  prepare

};
