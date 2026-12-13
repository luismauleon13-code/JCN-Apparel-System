
/* ======================================================
   JCN APPAREL PRINTING SERVICES
   ADMIN OPERATIONS SESSION MANAGEMENT
====================================================== */

(() => {

  'use strict';

  /* ======================================================
     01. SESSION CONFIGURATION
  ====================================================== */

  const root = document.documentElement;

  const login = '/admin/html/admin-login.html';

  const keys = [
    'adminToken',
    'adminUser',
    'admin',
    'staffToken',
    'staffUser'
  ];

  let token = '';

  let verified = false;

  let leaving = false;


  /* ======================================================
     02. REDIRECT TO ADMIN LOGIN
  ====================================================== */

  function redirect() {

    verified = false;

    root.dataset.jcnAdminOperations = 'pending';

    if (!leaving) {

      leaving = true;

      window.location.replace(login);

    }

    return false;

  }


  /* ======================================================
     03. ADMIN LOGOUT
  ====================================================== */

  function logout() {

    // Protect newer management sessions from other tabs.

    try {

      if (
        token &&
        localStorage.getItem('adminToken') === token &&
        [null, token].includes(
          localStorage.getItem('staffToken')
        )
      ) {

        keys.forEach(key => {

          localStorage.removeItem(key);

        });

      }

    } finally {

      redirect();

    }

  }


  /* ======================================================
     04. SESSION VERIFICATION FAILURE
  ====================================================== */

  function failure() {

    root.dataset.jcnAdminOperations = 'unavailable';

    return false;

  }


  /* ======================================================
     05. VERIFY ADMINISTRATOR SESSION
  ====================================================== */

  async function verify() {

    try {

      token =
        localStorage.getItem('adminToken') || '';

      const staffToken =
        localStorage.getItem('staffToken');


      /* CHECK EXISTING SESSION */

      if (
        !token ||
        (staffToken && staffToken !== token)
      ) {

        return redirect();

      }


      /* VERIFY SESSION THROUGH BACKEND */

      const response = await fetch(
        '/api/admin/session',
        {

          method: 'GET',

          cache: 'no-store',

          headers: {

            Authorization: `Bearer ${token}`,

            Accept: 'application/json'

          },

          signal: AbortSignal.timeout(15000)

        }
      );


      /* HANDLE UNAUTHORIZED ACCESS */

      if (
        response.status === 401 ||
        response.status === 403
      ) {

        return redirect();

      }


      /* HANDLE SERVER ERRORS */

      if (!response.ok) {

        return failure();

      }


      /* READ VERIFIED ADMINISTRATOR INFORMATION */

      const data = await response.json();

      const user = data?.user;


      /* VALIDATE ACTUAL ADMINISTRATOR ROLE */

      if (
        data?.success !== true ||
        !user?.id ||
        user.role !== 'admin' ||
        user.status !== 'active'
      ) {

        return redirect();

      }


      /* PROTECT AGAINST SESSION CHANGES */

      if (
        localStorage.getItem('adminToken') !== token ||
        ![null, token].includes(
          localStorage.getItem('staffToken')
        )
      ) {

        return redirect();

      }


      /* ==================================================
         06. SHARED OPERATIONAL SESSION

         Use the actual server-verified Administrator.

         Do not impersonate another staff role.
         Do not generate another authentication token.
      ================================================== */

      const actor = JSON.stringify({

        id: user.id,

        username: user.username,

        full_name: user.full_name,

        role: user.role,

        status: user.status

      });


      /* PROVIDE VERIFIED SESSION TO SHARED MODULES */

      localStorage.setItem(
        'staffToken',
        token
      );

      localStorage.setItem(
        'staffUser',
        actor
      );


      /* ENABLE ADMIN OPERATIONS */

      verified = true;

      root.dataset.jcnAdminOperations = 'ready';

      return true;

    } catch {

      return failure();

    }

  }


  /* ======================================================
     07. CROSS-TAB SESSION PROTECTION
  ====================================================== */

  window.addEventListener('storage', event => {

    if (
      event.key === null ||
      event.key === 'adminToken' ||
      event.key === 'staffToken' ||
      event.key === 'staffUser'
    ) {

      if (!verified) return;

      try {

        const actor = JSON.parse(

          localStorage.getItem('staffUser') || 'null'

        );

        if (
          localStorage.getItem('adminToken') !== token ||
          localStorage.getItem('staffToken') !== token ||
          actor?.role !== 'admin'
        ) {

          redirect();

        }

      } catch {

        redirect();

      }

    }

  });


  /* ======================================================
     08. INITIALIZE ADMIN OPERATIONS
  ====================================================== */

  window.JCNAdminOperations = Object.freeze({

    ready: verify(),

    logout

  });

})();
