const test=require('node:test');
const assert=require('node:assert/strict');
const {estimate}=require('../customer/js/jcn-studio-v2-sizing');

test('manual sizing compares rounded centimeter input with selected product widths in inches',()=>{
  const chart=[{size:'M',width:23,qty:4},{size:'S',width:22,qty:2}];
  const result=estimate(chart,{shirtWidth:55.9,chest:120},'Regular');
  assert.equal(result.size,'S');
  assert.equal(result.method,'flat width');
  assert.equal(estimate([{size:'L',width:22,qty:2}],{shirtWidth:55.9},'Regular').size,'L');
  assert.equal(estimate(chart,{chest:104},'Regular').size,'M');
  assert.equal(estimate(chart,{chest:104},'Slim').size,'S');
  assert.deepEqual(chart.map(row=>row.size),['M','S']);
});

test('missing chart widths, missing measurements and out-of-range requests stay actionable',()=>{
  const chart=[{size:'S',width:22,qty:0},{size:'M',width:23,qty:2}];
  assert.equal(estimate(chart,{shirtWidth:55},'Regular').available,false);
  assert.deepEqual(estimate(chart,{shirtWidth:100},'Regular'),{reason:'range'});
  assert.deepEqual(estimate(chart,{height:170},'Regular'),{reason:'measurement'});
  assert.deepEqual(estimate([{size:'S',width:0,qty:4}],{shirtWidth:55},'Regular'),{reason:'chart'});
});

test('an optional garment length matches the smallest width that also meets the required verified length',()=>{
  const chart=[{size:'S',width:22,length:25,qty:2},{size:'M',width:23,length:27,qty:0},{size:'L',width:24,length:28,qty:3}];
  assert.equal(estimate(chart,{shirtWidth:55},'Regular').size,'S');
  const match=estimate(chart,{shirtWidth:55,garmentLength:68.6},'Regular');
  assert.equal(match.size,'M');
  assert.equal(match.lengthCm,68.58);
  assert.equal(match.available,false);
  assert.equal(estimate(chart,{chest:104,garmentLength:69},'Regular').size,'L');
});

test('a confirmed length never treats an unmeasured length as a match',()=>{
  const chart=[{size:'S',width:22,qty:2},{size:'M',width:23,length:26,qty:2}];
  assert.equal(estimate(chart,{shirtWidth:55,garmentLength:64},'Regular').size,'M');
  assert.deepEqual(estimate(chart,{shirtWidth:55,garmentLength:70},'Regular'),{reason:'length-range'});
  assert.deepEqual(estimate([chart[0]],{shirtWidth:55,garmentLength:64},'Regular'),{reason:'length-chart'});
});
