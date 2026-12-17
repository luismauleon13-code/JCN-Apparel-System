(function(){
  'use strict';
  const d=document, loc=location;
  const local=((loc.protocol==='https:' && !['localhost','127.0.0.1'].includes(loc.hostname) && ['', '443'].includes(loc.port)) || (['http:','https:'].includes(loc.protocol) && ['localhost','127.0.0.1'].includes(loc.hostname) && ['5000','5500'].includes(loc.port)));
  const supportURL='/shared/jcn-smart-support-staff.html?jcnSmartSupport=1&portal=admin';
  const settingsURL='/shared/jcn-smart-support-settings.html?jcnSmartSupport=1';
  const groups=[['Administration',[['admin-dashboard.html','chart-line','Overview'],['manage-user.html','users','Manage Customers'],['manage-staff.html','user-tie','Manage Staff']]],['Cashier operations',[['admin-operations-cashier.html','wallet','Orders & Payments'],['admin-operations-cashier.html?view=records','receipt','Payment Records']]],['Inventory operations',[['admin-operations-products.html','shirt','Manage Products'],['admin-operations-preparation.html','box-open','Order Preparation'],['admin-operations-stock.html','clock-rotate-left','Stock History']]],['Design operations',[['admin-operations-design.html','palette','Design Requests']]],['General management',[['announcement.html','bullhorn','Announcements'],['reports.html','file-lines','Reports'],['admin-dashboard.html?view=reviews','star','Product Reviews'],['settings.html','gear','Settings']]]];
  function el(tag,cls,txt){const n=d.createElement(tag);if(cls)n.className=cls;if(txt)n.textContent=txt;return n;}
  function link(href,icon,label){const a=el('a');a.href=href;const i=el('i','fa-solid fa-'+icon);i.setAttribute('aria-hidden','true');a.append(i,el('span','',label));return a;}
  function brand(){const a=el('a','jcn-unified-brand');a.href='/admin/html/admin-dashboard.html';const t=el('span');t.append(el('strong','','JCN Apparel'),el('small','','Administrator'));a.append(el('span','jcn-unified-logo','JCN'),t);return a;}
  function heading(t){return el('div','jcn-admin-nav-heading',t);}
  function norm(href){const u=new URL(href,loc.href);return u.pathname+'?'+(u.searchParams.get('view')||'');}
  function addSupport(nav){let wrap=d.getElementById('jcnSupportPortalLinks');if(!wrap){wrap=el('div');wrap.id='jcnSupportPortalLinks';wrap.append(heading('Customer support'),link(supportURL,'headset','Smart Support'),link(settingsURL,'sliders','Support Settings'));}else if(!wrap.querySelector('.jcn-admin-nav-heading')){wrap.prepend(heading('Customer support'));}wrap.hidden=!local;wrap.style.display=local?'contents':'none';nav.append(wrap);for(const a of wrap.querySelectorAll('a')){const u=new URL(a.href);if(u.pathname===loc.pathname){a.classList.add('active');a.setAttribute('aria-current','page');}}}
  function decorate(nav,generated){nav.classList.add('jcn-unified-nav');if(!generated){for(const n of nav.querySelectorAll('.jcn-admin-nav-heading'))n.remove();const children=[...nav.children];for(const [name,items] of groups){const first=items[0][0];const node=children.find(n=>n.tagName==='A'&&norm(n.href)===norm('/admin/html/'+first));if(node)nav.insertBefore(heading(name),node);}}addSupport(nav);}
  function mount(){if(d.querySelector('.jcn-unified-sidebar'))return;const body=d.body;if(!body)return;const view=body.dataset.jcnSupportView;
    if(view){const portal=window.JCNSupportPortal;const params=new URLSearchParams(loc.search);
      if(!local||params.get('jcnSmartSupport')!=='1'||(view==='staff'&&params.get('portal')!=='admin')||!portal?.readSession?.(localStorage,'admin','admin'))return;
      const sidebar=el('aside','jcn-unified-sidebar');const nav=el('nav','jcn-unified-nav');nav.setAttribute('aria-label','Admin menu');for(const [name,items] of groups){nav.append(heading(name));for(const [href,icon,label] of items)nav.append(link('/admin/html/'+href,icon,label));}addSupport(nav);const logoutSession = portal.readSession(
  localStorage, 'admin', 'admin'
);

const logout = el('button', 'jcn-unified-logout');

logout.id = 'jcnSupportLogoutBtn';
logout.type = 'button';

const logoutIcon = el(
  'i',
  'fa-solid fa-right-from-bracket'
);

logoutIcon.setAttribute('aria-hidden', 'true');

logout.append(
  logoutIcon,
  el('span', '', 'Logout')
);

logout.addEventListener('click', async () => {

  if (!await window.JCNManagementDialogs.confirm('Are you sure you want to logout?', {title:'Logout confirmation', confirmText:'Yes, Logout'})) {
    return;
  }

  logout.disabled = true;

  const current = portal.readSession(
    localStorage, 'admin', 'admin'
  );

  if (
    !current ||
    current.token !== logoutSession?.token
  ) {
    location.replace('/admin/html/admin-login.html');
    return;
  }

  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(), 4000
  );

  let confirmed = false;

  try {

    const response = await fetch('/api/staff/logout', {
      method: 'POST',
      cache: 'no-store',
      keepalive: true,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + current.token
      }
    });

    const result = await response.json();

    confirmed = response.ok &&
      result?.success === true;

  } catch {
    confirmed = false;
  } finally {
    clearTimeout(timeout);
  }

  const latest = portal.readSession(
    localStorage, 'admin', 'admin'
  );

  if (latest?.token === current.token) {

    if (!confirmed) {
      await window.JCNManagementDialogs.alert('Server logout could not be confirmed. You will be signed out locally.', {title:'Connection notice'});
    }

    [
      'adminToken',
      'adminUser',
      'admin',
      'staffToken',
      'staffUser'
    ].forEach(key => localStorage.removeItem(key));
  }

  location.replace('/admin/html/admin-login.html');
});

sidebar.append(
  brand(),
  el('p', 'jcn-unified-label', 'Admin workspace'),
  nav,
  logout
);

body.prepend(sidebar);

body.classList.add(
  'jcn-unified-fixed',
  'jcn-unified-support'
);

return;
    }
    if(!/^\/(?:public\/)?admin\/html\//.test(loc.pathname))return;
    const nav=d.querySelector('.jcn-admin-operation-nav,.dashboard-menu');if(!nav)return;
    const generated=nav.classList.contains('jcn-admin-operation-nav');const name=loc.pathname.split('/').pop();
    if(generated&&['admin-operations-cashier.html','admin-operations-design.html'].includes(name)){
      const aside=nav.closest('aside');if(!aside)return;const oldBrand=aside.querySelector('.brand');if(oldBrand)oldBrand.hidden=true;const oldLabel=aside.querySelector('.nav-label,.nav-heading');if(oldLabel)oldLabel.hidden=true;aside.prepend(brand(),el('p','jcn-unified-label','Admin workspace'));aside.classList.add('jcn-unified-sidebar','jcn-unified-native');body.classList.add(name==='admin-operations-cashier.html'?'jcn-native-cashier':'jcn-native-design');decorate(nav,true);const logout=aside.querySelector('#logoutButton,#logoutBtn');if(logout)logout.classList.add('jcn-unified-logout');return;
    }
    // JCN OVERVIEW SINGLE-COLUMN FIX V1
    if(name==='admin-dashboard.html'){
      const oldMenu=nav.closest('.col-lg-4');
      const wrapper=d.querySelector('[data-jcn-admin-dashboard]');
      const content=d.getElementById('jcnAdminContentColumn');
      if(!oldMenu||!wrapper||!content||oldMenu.parentElement!==content.parentElement)return;
      const sidebar=el('aside','jcn-unified-sidebar jcn-overview-sidebar');
      const logout=oldMenu.querySelector('#adminLogoutBtn');
      // Decorate while the original menu is still present; retain event listeners.
      decorate(nav,generated);
      sidebar.append(brand(),el('p','jcn-unified-label','Admin workspace'));
      body.prepend(sidebar);
      sidebar.append(nav);
      if(logout){logout.classList.add('jcn-unified-logout');sidebar.append(logout);}
      content.parentElement.classList.add('jcn-overview-content-row');
      content.classList.add('jcn-full-content');
      oldMenu.classList.add('jcn-old-menu');
      body.classList.add('jcn-unified-fixed','jcn-overview-fixed');
      return;
    }
    const old=nav.closest('aside');if(!old)return;
    const sidebar=el('aside','jcn-unified-sidebar');const logout=old.querySelector('#adminLogoutBtn,#inventoryLogoutBtn');sidebar.append(brand(),el('p','jcn-unified-label','Admin workspace'),nav);decorate(nav,generated);if(logout){logout.classList.add('jcn-unified-logout');sidebar.append(logout);}const parent=old.parentElement;old.classList.add('jcn-old-menu');if(parent){parent.style.gridTemplateColumns='minmax(0, 1fr)';for(const child of parent.children)if(child!==old&&(child.matches('main,.inventory-content,#jcnAdminContentColumn,.col-lg-9')))child.classList.add('jcn-full-content');}
    // Keep the session gate intact: new sidebar is a direct body child, so existing gate hides it until verified.
    body.prepend(sidebar);body.classList.add('jcn-unified-fixed');
  }
  if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
