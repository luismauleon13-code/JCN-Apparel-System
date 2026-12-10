const test = require('node:test');
const assert = require('node:assert/strict');
const bodyFit = require('../customer/js/jcn-bodyfit-measurements');
test('front capture survives a turn and brief occlusion, but not lost continuity or a second person',()=>{
  const front={track:{x:0,y:0.7,height:0.3,aspect:1.33}};
  assert.equal(bodyFit.continuity(front,{ok:false,reason:'side',track:{...front.track}},2000,0).keep,true);
  assert.equal(bodyFit.continuity(front,{ok:false,reason:'visibility'},1000,0).keep,true);
  assert.equal(bodyFit.continuity(front,{ok:false,reason:'missing'},3501,0).keep,false);
  assert.equal(bodyFit.continuity(front,{ok:true,track:{...front.track,x:0.4}},1000,0).keep,false);
  assert.equal(bodyFit.continuity(front,{reason:'multiple'},1,0).keep,false);
});
test('multiple people remain blocked even when lighting is poor',()=>{
  assert.equal(bodyFit.assess([[],[]],640,480,'front','dark').reason,'multiple');
});

function pose(side = false) {
  const points = Array(33);
  const set = (id, x, y) => { points[id] = { x, y, visibility: 0.95, presence: 0.95 }; };
  set(0, 0.5, 0.16);
  set(2, 0.47, 0.14);
  set(5, 0.53, 0.14);
  for (const [id, y, offset] of [[11, 0.32, 0.075], [23, 0.55, 0.06], [25, 0.70, 0.05],
    [27, 0.85, 0.05], [29, 0.90, 0.05], [31, 0.91, 0.05]]) {
    const distance = side ? 0.02 : offset;
    set(id, 0.5 - distance, y);
    set(id + 1, 0.5 + distance, y);
  }
  return points;
}

function upperBody(side = false) {
  const points = Array(25);
  const set = (id, x, y) => { points[id] = { x, y, visibility: 0.95, presence: 0.95 }; };
  set(0, side ? 0.45 : 0.5, 0.18);
  set(2, 0.47, 0.16);
  set(5, 0.53, 0.16);
  set(7, 0.44, 0.19);
  set(8, 0.56, 0.19);
  for (const [id, y, offset] of [[11, 0.36, 0.105], [13, 0.66, 0.12], [23, 0.82, 0.07]]) {
    const distance = side ? 0.02 : offset;
    set(id, 0.5 - distance, y);
    set(id + 1, 0.5 + distance, y);
  }
  return points;
}

const assess = (points, view = 'front') => bodyFit.assess([points], 640, 480, view, null, 'full');
const assessUpper = (points, view = 'front') => bodyFit.assess([points], 640, 480, view);

test('BodyFit admits one well-framed upright person in the requested orientation', () => {
  assert.equal(assess(pose()).ok, true);
  assert.equal(assess(pose(), 'side').reason, 'side');
  assert.equal(assess(pose(true)).reason, 'front');
  assert.equal(assess(pose(true), 'side').ok, true);
  assert.equal(bodyFit.assess([pose(), pose()], 640, 480, 'front').reason, 'multiple');
  assert.equal(bodyFit.assess([], 640, 480, 'front').reason, 'missing');
});

test('BodyFit rejects cropping, distant poses, occluded joints and stance failures', () => {
  const cropped = pose();
  cropped[31].y = 0.98;
  assert.equal(assess(cropped).reason, 'framing');
  const head = pose();
  head[0].y = 0.08;
  assert.equal(assess(head).reason, 'framing');
  const distant = pose().map(point => ({ ...point, y: 0.3 + point.y * 0.5 }));
  assert.equal(assess(distant).reason, 'closer');
  const occluded = pose();
  occluded[29].visibility = 0.2;
  assert.equal(assess(occluded).reason, 'visibility');
  const side = pose(true);
  side[30].visibility = 0.2;
  assert.equal(assess(side, 'side').ok, true);
  side[29].visibility = 0.2;
  assert.equal(assess(side, 'side').reason, 'visibility');
  const bent = pose();
  bent[25].y = 0.8;
  bent[27].y = 0.75;
  assert.equal(assess(bent).reason, 'upright');
});

test('Head-to-hip front and side capture accept an upper body with the knees and feet outside the frame', () => {
  const front = assessUpper(upperBody());
  const profile = upperBody(true);
  profile[12].visibility = 0.2;
  profile[14].visibility = 0.2;
  profile[24].visibility = 0.2;
  assert.equal(front.ok, true);
  assert.equal(assessUpper(profile, 'side').ok, true);
  assert.equal(assess(upperBody()).reason, 'visibility');
  assert.equal(front.footY, null);
  assert.deepEqual(bodyFit.proportions(front), { shoulder: 44, torso: 72, hip: 67 });
  assert.deepEqual(bodyFit.estimateScale(front, { heightCm: 170, crown: .08, sole: .92, confirmed: true }), { reason: 'full' });
});

test('Head-to-hip capture blocks poorly framed or unclear shoulders, elbows, hips, and head', () => {
  for (const id of [0, 11, 13, 23]) {
    const points = upperBody();
    points[id].presence = 0.15;
    assert.equal(assessUpper(points).reason, 'visibility');
  }
  const profile = upperBody(true);
  profile[13].visibility = profile[14].visibility = 0.1;
  assert.equal(assessUpper(profile, 'side').reason, 'visibility');
  const hipCrop = upperBody();
  hipCrop[24].y = 0.97;
  assert.equal(assessUpper(hipCrop).reason, 'framing');
  const headCrop = upperBody();
  headCrop[0].y = 0.09;
  assert.equal(assessUpper(headCrop).reason, 'framing');
  const armsUp = upperBody();
  armsUp[13].y = 0.33;
  assert.equal(assessUpper(armsUp).reason, 'arms');
});

test('Head-to-hip capture requires one subject and a clear front or side angle', () => {
  assert.equal(assessUpper(upperBody(), 'side').reason, 'side');
  assert.equal(assessUpper(upperBody(true)).reason, 'front');
  assert.equal(bodyFit.assess([upperBody(), upperBody()], 640, 480, 'front').reason, 'multiple');
  const ambiguous = upperBody();
  ambiguous[11].x = 0.43;
  ambiguous[12].x = 0.57;
  assert.equal(assessUpper(ambiguous).reason, 'front');
  assert.equal(assessUpper(ambiguous, 'side').reason, 'side');
});

test('Front capture asks the customer to face forward and level the camera', () => {
  const turnedHead = upperBody();
  turnedHead[0].x = 0.55;
  assert.equal(assessUpper(turnedHead).reason, 'head');
  const angledCamera = upperBody();
  angledCamera[11].y += 0.12;
  assert.equal(assessUpper(angledCamera).reason, 'level');
});

test('Side capture keeps the observed arm and hip through minor visibility changes', () => {
  const profile = upperBody(true);
  profile[11].visibility = 0.88;
  const check = preferredSide => bodyFit.assess([profile], 640, 480, 'side', null, 'upper', preferredSide);
  assert.equal(check().trackedSide, 12);
  assert.equal(check(11).trackedSide, 11);
  profile[13].visibility = 0.2;
  assert.equal(check(11).trackedSide, 12);
});

test('BodyFit holds capture for representative underexposed and overexposed frames', () => {
  const frame = level => new Uint8Array(Array.from({ length: 10 }, () => [level, level, level, 255]).flat());
  assert.equal(bodyFit.lightProblem([]), 'waiting');
  assert.equal(bodyFit.lightProblem(frame(15)), 'dark');
  assert.equal(bodyFit.lightProblem(frame(248)), 'bright');
  assert.equal(bodyFit.lightProblem(frame(120)), null);
  assert.equal(bodyFit.assess([pose()], 640, 480, 'front', 'dark').reason, 'dark');
});


test('BodyFit requires three continuous seconds of valid stable capture for each view', () => {
  for (const view of ['front', 'side']) {
    verifyCountdown(
      assessUpper(upperBody(view === 'side'), view)
    );
  }

  verifyCountdown(assess(pose()));
});

function verifyCountdown(sample) {

  assert.equal(sample.ok,true);

  let progress=bodyFit.advanceCapture(
    null,sample,0
  );

  assert.equal(progress.seconds,3);
  assert.equal(progress.captured,false);

  for(let now=200;now<=3000;now+=200){

    progress=bodyFit.advanceCapture(
      progress.hold,sample,now
    );

    const expectedSeconds=
      now===3000
        ? 0
        : Math.max(1,Math.ceil((3000-now)/1000));

    assert.equal(
      progress.seconds,
      expectedSeconds,
      'Incorrect countdown at '+now+'ms'
    );

    assert.equal(
      progress.captured,
      now===3000,
      'Incorrect capture state at '+now+'ms'
    );
  }

  assert(
    progress.hold.observations.length>=5
  );
}


test('BodyFit restarts its hold after motion, a missing frame or degraded quality', () => {
  const sample = assess(pose());
  const previous = { anchor: sample.anchor, trackedSide: sample.trackedSide, since: 0, last: 4500 };
  const moving = { ...sample, anchor: sample.anchor.map((value, index) => index ? value : value + 0.03) };
  assert.equal(bodyFit.advanceCapture(previous, moving, 4600).hold.since, 4600);
  assert.equal(bodyFit.advanceCapture(previous, sample, 6000).hold.since, 6000);
  assert.deepEqual(bodyFit.advanceCapture(previous, { ok: false }, 4600), { hold: null, seconds: null, captured: false });
});

test('Head-to-hip countdown starts over on arm motion and clears on occlusion or a second pose', () => {
  const points = upperBody();
  const sample = assessUpper(points);
  const hold = { anchor: sample.anchor, trackedSide: sample.trackedSide, since: 0, last: 4300 };
  points[13].y += 0.055;
  assert.equal(bodyFit.advanceCapture(hold, assessUpper(points), 4500).hold.since, 4500);
  points[13].visibility = 0.2;
  assert.equal(bodyFit.advanceCapture(hold, assessUpper(points), 4500).hold, null);
  const multiple = bodyFit.assess([upperBody(), upperBody()], 640, 480, 'front');
  assert.equal(bodyFit.advanceCapture(hold, multiple, 4500).seconds, null);
});

test('Subject framing permits a turn in place while rejecting shifts or abrupt scale changes between views', () => {
  const front = assessUpper(upperBody());
  const side = assessUpper(upperBody(true), 'side');
  assert.equal(bodyFit.sameFraming(front.track, side.track), true);
  const shifted = upperBody(true).map(point => ({...point, x:point.x + 0.21}));
  assert.equal(bodyFit.sameFraming(front.track, assessUpper(shifted, 'side').track), false);
  assert.equal(bodyFit.sameFraming(front.track, {...side.track, height:side.track.height * .6}), false);
  assert.equal(bodyFit.sameFraming(front.track, {...side.track, aspect:9/16}), false);
});

test('Camera fit notes use the median stable projection instead of the last noisy frame', () => {
  const usual = assessUpper(upperBody());
  const noisy = { ...usual, shoulderSpan: usual.shoulderSpan + 0.02, torsoSpan: usual.torsoSpan - 0.02 };
  const summary = bodyFit.summarizeCapture([usual, usual, noisy]);
  assert.equal(summary.shoulderSpan, usual.shoulderSpan);
  assert.equal(summary.torsoSpan, usual.torsoSpan);
});

test('Front and side compare normalized torso projections and flag inconsistent pairs', () => {
  const front = assessUpper(upperBody());
  const side = assessUpper(upperBody(true), 'side');
  assert.deepEqual(bodyFit.compareViews(front, side), { front: 72, side: 72, agrees: true });
  assert.deepEqual(bodyFit.compareViews(front, { ...side, torsoSpan: side.span * 0.55 }), { front: 72, side: 55, agrees: false });
});

test('BodyFit uses image aspect ratio and keeps unscaled results as landmark proportions', () => {
  const front = assess(pose());
  assert.deepEqual(bodyFit.proportions(front), { shoulder: 27, torso: 31, hip: 80 });
  const portrait = pose().map(point => ({ ...point, x: 0.5 + (point.x - 0.5) * (4 / 3) / (3 / 4) }));
  assert.deepEqual(bodyFit.proportions(bodyFit.assess([portrait], 480, 640, 'front', null, 'full')), bodyFit.proportions(front));
});

test('BodyFit reports only projected spans in centimeters after height and reference confirmation', () => {
  const front = assess(pose());
  const reference = { heightCm: 170, crown: 0.07, sole: 0.92, confirmed: true };
  assert.deepEqual(bodyFit.estimateScale(front, reference), { shoulderCm: 40, torsoCm: 46 });
  assert.deepEqual(bodyFit.estimateScale(front, { ...reference, heightCm: NaN }), { reason: 'height' });
  assert.deepEqual(bodyFit.estimateScale(front, { ...reference, crown: 0.16 }), { reason: 'markers' });
  assert.deepEqual(bodyFit.estimateScale(front, { ...reference, sole: 0.78 }), { reason: 'markers' });
  assert.deepEqual(bodyFit.estimateScale(front, { ...reference, confirmed: false }), { reason: 'confirm' });
  assert.deepEqual(bodyFit.estimateScale(null, reference), { reason: 'markers' });
});
