(function(){
  'use strict';
  const doc=document, role=doc.currentScript?.dataset.role;
  const config={cashier:['Cashier','Cashier navigation','/Cashier/html/cashier-dashboard.html'],inventory_staff:['Inventory Staff','Inventory','/Inventory/html/inventory-product.html'],graphic_designer:['Graphic Designer','Graphic Designer Navigation','/graphic-designer/html/designer-dashboard.html']}[role];
  if(!config)return;
  function el(tag,cls,txt){const n=doc.createElement(tag);if(cls)n.className=cls;if(txt)n.textContent=txt;return n;}
  function icon(n,name){if(n&&!n.querySelector('i')){const i=el('i','fa-solid fa-'+name);i.setAttribute('aria-hidden','true');n.prepend(i);}}
  function mount(){
    const nav=[...doc.querySelectorAll('aside nav')].find(n=>(n.getAttribute('aria-label')||'').startsWith(config[1]));
    if(!nav)return;
    const sidebar=nav.closest('aside');if(!sidebar||sidebar.classList.contains('jcn-unified-sidebar'))return;
    const logout=sidebar.querySelector('#logoutButton,#inventoryLogoutBtn,#logoutBtn');
    if(!logout)return;
    const brand=el('a','jcn-unified-brand');brand.href=config[2];
    const name=el('span');name.append(el('strong','','JCN Apparel'),el('small','',config[0]));brand.append(el('span','jcn-unified-logo','JCN'),name);
    const menuLabel=el('p','jcn-unified-label','Staff workspace');
    nav.classList.add('jcn-unified-nav');
    nav.prepend(el('div','jcn-admin-nav-heading','Operations'));
    const support=nav.querySelector('#jcnStaffSupportLink');
    if(support){const heading=el('div','jcn-admin-nav-heading','Customer support');heading.hidden=support.style.display==='none';support.hidden=heading.hidden;nav.insertBefore(heading,support);}
    if(role==='cashier'){icon(nav.querySelector('[data-view="orders"]'),'wallet');icon(nav.querySelector('[data-view="records"]'),'receipt');}
    icon(logout,'right-from-bracket');logout.classList.add('jcn-unified-logout');
    sidebar.classList.add('jcn-unified-sidebar','jcn-unified-native','jcn-staff-sidebar');
    for(const n of sidebar.querySelectorAll('.brand,.nav-label,.nav-heading,.inventory-menu-title'))n.hidden=true;
    // Keep existing nav and logout nodes (including their event handlers).
    if(role==='inventory_staff'){
      const oldParent=nav.parentElement;
      sidebar.append(nav,logout);
      if(oldParent!==sidebar && oldParent.classList.contains('dashboard-card'))oldParent.hidden=true;
      const layout=sidebar.parentElement;
      layout.classList.add('jcn-staff-single-content');
      doc.body.prepend(sidebar);
      doc.body.classList.add('jcn-unified-fixed','jcn-staff-inventory');
    }else{
      doc.body.classList.add(role==='cashier'?'jcn-native-cashier':'jcn-native-design');
    }
    sidebar.prepend(brand,menuLabel);
    doc.body.classList.add('jcn-staff-workspace');
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
