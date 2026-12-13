'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.join(__dirname,'..'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
const view=require('../shared/js/jcn-studio-v2-bulk-staff-view');
const src=read('shared/js/jcn-studio-v2-bulk-staff-preview.js');
function run({page='cashier-dashboard.html',hostname='127.0.0.1',protocol='http:',port='5000',search='?bulk_staff_preview=1',model=view}={}){
 function node(tag){return {tag,textContent:'',children:[],style:{},events:{},appendChild(x){this.children.push(x);return x;},insertBefore(x){this.children.unshift(x);return x;},replaceChildren(){this.children=[];},setAttribute(){},addEventListener(k,v){this.events[k]=v;}};}
 const body=node('body'),existing=node('button');existing.textContent='Existing action';body.appendChild(existing);
 const document={body,readyState:'complete',querySelector:()=>body,getElementById:id=>walk(body).find(e=>e.id===id),createElement:node};
 const window={location:{pathname:'/staff/'+page,protocol,hostname,port,search},JCNBulkStaffView:model};
 const context=vm.createContext({window,document,URLSearchParams,fetch:()=>{throw Error('Network forbidden');}});vm.runInContext(src,context);
 return {body,existing,context,panel:document.getElementById('jcn-bulk-staff-preview'),select:document.getElementById('jcn-bulk-staff-scenario')};
}
function walk(e){return [e,...e.children.flatMap(walk)];}
const text=e=>walk(e).map(x=>x.textContent).join(' ');
function select(r,i){r.select.value=String(i);r.select.events.change();}
test('cashier local preview displays partial payment and separate capture record',()=>{const r=run();assert.match(text(r.panel),/Partially Paid/);assert.match(text(r.panel),/3500.00/);assert.match(text(r.panel),/FIXTURE-CAP-5/);assert.match(text(r.panel),/Release Order: Blocked/);});
test('cashier unpaid scenario blocks verify and release',()=>{const r=run();select(r,0);assert.match(text(r.panel),/Verify Payment: Blocked/);assert.match(text(r.panel),/Release Order: Blocked/);});
test('cashier deposit scenario permits verification in simulation only',()=>{const r=run();select(r,1);assert.match(text(r.panel),/Verify Payment: Eligible/);assert.ok(walk(r.panel).filter(e=>e.tag==='button').every(b=>b.disabled));});
test('cashier full payment scenario shows two receipts and disabled release',()=>{const r=run();select(r,4);assert.match(text(r.panel),/FIXTURE-CAP-5/);assert.match(text(r.panel),/FIXTURE-CAP-6/);assert.match(text(r.panel),/Release Order: Eligible/);assert.ok(walk(r.panel).filter(e=>e.tag==='button').every(b=>b.disabled));});
test('inventory requires cashier verification in simulation',()=>{const r=run({page:'order-preparation.html'});select(r,1);assert.match(text(r.panel),/Prepare Order: Blocked/);select(r,2);assert.match(text(r.panel),/Prepare Order: Eligible/);assert.doesNotMatch(text(r.panel),/Release Order/);});
test('ordinary local page unchanged without flag',()=>{const r=run({search:''});assert.equal(r.panel,undefined);assert.deepEqual(r.body.children,[r.existing]);});
test('hosted page cannot mount even with flag',()=>assert.equal(run({hostname:'jcn.example.com'}).panel,undefined));
test('other port and protocol blocked',()=>{assert.equal(run({port:'8080'}).panel,undefined);assert.equal(run({protocol:'https:'}).panel,undefined);});
test('unknown page and missing view blocked',()=>{assert.equal(run({page:'customer-orders.html'}).panel,undefined);assert.equal(run({model:null}).panel,undefined);});
test('invalid data model fails closed',()=>assert.match(text(run({model:{display:()=>null}}).panel),/unavailable/));
test('existing action untouched and repeat mount prevented',()=>{const r=run();vm.runInContext(src,r.context);assert.equal(walk(r.body).filter(e=>e.id==='jcn-bulk-staff-preview').length,1);assert.equal(r.existing.disabled,undefined);assert.equal(r.existing.textContent,'Existing action');});
test('root and public previews identical; actual pages include both scripts in sequence',()=>{assert.equal(src,read('public/shared/js/jcn-studio-v2-bulk-staff-preview.js'));for(const f of ["Cashier/html/cashier-dashboard.html","Inventory/html/order-preparation.html","public/Cashier/html/cashier-dashboard.html","public/Inventory/html/order-preparation.html"]){const h=read(f),a=h.indexOf('jcn-studio-v2-bulk-staff-view.js?v=11f2'),b=h.indexOf('jcn-studio-v2-bulk-staff-preview.js?v=11f2');assert.ok(a>=0&&b>a,f);}});
