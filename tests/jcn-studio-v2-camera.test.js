'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const viewer = fs.readFileSync(require.resolve('../customer/js/jcn-studio-v2-3d-viewer'), 'utf8');
const sample = viewer.slice(viewer.indexOf('function printPoint('), viewer.indexOf('function chartLocalPoint('));

function hit(object, x, distance = 3.146) {
  return { object, distance, uv1: {
    x, y: .5,
    distanceTo(other) { return Math.hypot(this.x - other.x, this.y - other.y); },
    clone() { return { lerp: (other,t) => ({x: x + t*(other.x-x), y: .5}) }; }
  }};
}

function center(main, left, right) {
  const ctx = {
    viewport: { getBoundingClientRect: () => ({left:0, top:0, width:590, height:630}) },
    garmentRoot: {}, printSurfaces: new Map([['back','back'],['front','front']]),
    surfaceHit(x) {
      assert(Math.abs(x)*590/2 <= .051);
      return x === 0 ? main : x < 0 ? left : right;
    }
  };
  return vm.runInNewContext(sample + '\nprintPoint({clientX:295,clientY:315})', ctx);
}

test('Oversized tee focus recovers the back print across a subpixel seam', () => {
  const point = center(hit('lining', .5, 3.151), hit('back', .499962), hit('back', .500038));
  assert.equal(point.side, 'back');
  assert.equal(point.x, 50);
  assert.equal(point.y, 50);
});

test('Focus rejects occlusion, missing fabric, different sides and discontinuous UVs', () => {
  const left = hit('back', .499962), right = hit('back', .500038);
  const lining = hit('lining', .5, 3.151);
  assert.equal(center(hit('trim', .5, 3), left, right), null);
  assert.equal(center(lining, left, null), null);
  assert.equal(center(lining, left, hit('front', .500038)), null);
  assert.equal(center(lining, left, hit('back', .75)), null);
  assert.equal(center(null, left, right), null);
  assert.equal(center(hit('front', .25), left, right).x, 25);
});
