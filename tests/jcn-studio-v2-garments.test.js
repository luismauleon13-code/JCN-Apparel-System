const test=require('node:test');
const assert=require('node:assert/strict');
const registry=require('../customer/js/jcn-studio-v2-garments');
const catalog=require('../backend/routes/jcn-studio-catalog');

const tee='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const hoodie='33333333-3333-4333-8333-333333333333';
const profile='jcn-reference-tee-v1';
const oversized='b084ab59-9caf-49d5-ae3d-26f391464337';
const oversizedProfile='jcn-oversized-tee-v1';
const regular='05b19409-2c8c-421a-8446-6019ff531023';
const regularProfile='jcn-classic-regular-tee-v1';
const longSleeve='7e9bdf92-a9e0-4232-b7f7-93bca33de3c1';
const crewneckProfile='review-french-terry-crewneck';
const blackPolo='e0f42588-eb7d-4e72-85cf-ead43a9ec65a';
const whitePolo='fe307f6f-01ca-46ad-a7a1-5e942c9ad391';
const plainPoloProfile='review-plain-pique-polo';
const tippedPoloProfile='review-tipped-pique-polo';

test('registry checks exact assignments and the profile category',()=>{
  const assignments=registry.readProductAssignments(tee+'='+profile+',invalid='+profile+','+other+'=missing');
  assert.equal(assignments.size,1);
  assert.equal(registry.resolve(assignments.get(tee),'T-Shirt').chart,'reference-tee-torso-v1');
  assert.equal(registry.resolve(assignments.get(tee),'Hoodie'),null);
  assert.equal(registry.resolve(assignments.get(other),'T-Shirt'),null);
  assert.equal(registry.forProduct(assignments,tee,' t_shirt '),registry.resolve(profile,'T-Shirt'));
  assert.equal(registry.forProduct(assignments,tee,'crewneck'),null);
  assert.deepEqual(registry.categories,['T-Shirt','Hoodie','Polo Shirt','Sweatshirt']);
  assert.equal(registry.canonicalCategory('  polo--shirt '),'Polo Shirt');
});

test('the oversized cut is restricted to its exact catalog product',()=>{
  const assignments=registry.readProductAssignments(`${oversized}=${oversizedProfile},${other}=${oversizedProfile}`);
  assert.equal(registry.forProduct(assignments,oversized.toUpperCase(),'T-Shirt').id,oversizedProfile);
  assert.equal(registry.forProduct(assignments,other,'T-Shirt'),null);
  assert.equal(registry.forProduct(assignments,oversized,'Hoodie'),null);
  assert.equal(registry.resolve(oversizedProfile,'T-Shirt',other),null);
});

test('classic regular and oversized have distinct assets and transferable artwork',()=>{
  const assignments=registry.readProductAssignments(`${regular}=${regularProfile},${oversized}=${oversizedProfile}`);
  const from=registry.forProduct(assignments,regular,'T-Shirt');
  const to=registry.forProduct(assignments,oversized,'T-Shirt');
  assert.equal(from.id,regularProfile);
  assert.notEqual(from.path,to.path);
  assert.notEqual(from.chart,to.chart);
  assert.equal(registry.resolve(regularProfile,'T-Shirt',oversized),null);
  assert.equal(registry.resolve(oversizedProfile,'T-Shirt',regular),null);
  assert.equal(registry.resolve(regularProfile,'Hoodie',regular),null);
  assert.equal(registry.canTransferArtwork(from,to),true);
  assert.equal(registry.canTransferArtwork(to,from),true);
  assert.equal(registry.canTransferArtwork(to,null),false);
  assert.equal(registry.canTransferArtwork(to,registry.resolve(profile,'T-Shirt')),false);
});

test('pending crewneck cannot resolve through configuration or catalog metadata',()=>{
  const assignments=registry.readProductAssignments(`${longSleeve}=${crewneckProfile},${other}=${crewneckProfile}`);
  assert.equal(assignments.size,0);
  assert.equal(registry.resolve(crewneckProfile,'Sweatshirt',longSleeve),null);
  assert.equal(registry.resolve(crewneckProfile,'Sweatshirt',other),null);
  assert.equal(registry.resolve(crewneckProfile,'Sweatshirt',null),null);
  assert.equal(registry.resolve(crewneckProfile,'Sweatshirt'),null);
});

test('pending polo profiles reject both catalog candidates',()=>{
  for(const model of [plainPoloProfile,tippedPoloProfile]){
    const assignments=registry.readProductAssignments(`${blackPolo}=${model},${whitePolo}=${model}`);
    assert.equal(assignments.size,0);
    for(const productId of [blackPolo,whitePolo,undefined]){
      assert.equal(registry.resolve(model,'Polo Shirt',productId),null);
    }
  }
});

test('catalog exposes only valid product and category assignments',async()=>{
  const original=process.env.JCN_STUDIO_GARMENT_MODELS;
  process.env.JCN_STUDIO_GARMENT_MODELS=[`${tee}=${profile}`,`${hoodie}=${profile}`,`${longSleeve}=${crewneckProfile}`,
    `${blackPolo}=${tippedPoloProfile}`,`${whitePolo}=${plainPoloProfile}`].join(',');
  try{
    const defaults={price:257,colors:['Black'],sizes:[{size:'M',qty:5}],is_customizable:true};
    const rows=[{...defaults,id:tee,title:'Explicit reference',category:'T-Shirt'},
      {...defaults,id:other,title:'Classic Regular T-Shirt',category:'T-Shirt'},
      {...defaults,id:hoodie,title:'Hoodie',category:'Hoodie'},
      {...defaults,id:longSleeve,title:'Premium White Long Sleeve Shirt',category:'Sweatshirt'},
      {...defaults,id:blackPolo,title:'Premium Black Polo Shirt',category:'Polo Shirt'},
      {...defaults,id:whitePolo,title:'Premium Classic White Polo Shirt',category:'Polo Shirt'}];
    let handler;
    catalog({app:{get:(path,route)=>{assert.equal(path,'/api/customer/studio/catalog');handler=route;}},
      supabase:{from:()=>({select:()=>({limit:async()=>({data:rows})})})}});
    let response;
    let statusCode = 200;

const headers = {};

const mockResponse = {
  set(name, value) {
    headers[name.toLowerCase()] = value;
    return this;
  },

  status(code) {
    statusCode = code;
    return this;
  },

  json(value) {
    response = value;
    return this;
  }
};

await handler({}, mockResponse);

assert.equal(statusCode, 200);
assert.equal(headers['cache-control'], 'no-store');
    assert.equal(response.success,true);
    assert.deepEqual(response.products.map(p=>[p.id,p.studio_model_id]),[
      [tee,profile],[other,null],[hoodie,null],[longSleeve,null],[blackPolo,null],[whitePolo,null]
    ]);
  }finally{
    if(original===undefined)delete process.env.JCN_STUDIO_GARMENT_MODELS;
    else process.env.JCN_STUDIO_GARMENT_MODELS=original;
  }
});
