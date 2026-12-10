
const test=require("node:test");
const assert=require("node:assert/strict");

const measure=require(
    "../customer/js/jcn-bodyfit-measurements"
);

function sample(overrides={}){

    return {
        ok:true,
        mode:"upper",
        trackedSide:11,
        anchor:[0.2,0.3,0.4,0.5],
        shoulderSpan:0.3,
        hipSpan:0.2,
        torsoSpan:0.4,
        span:0.6,
        ...overrides
    };
}

function advance(
    from=0,
    until=3000,
    input=sample(),
    initial=null
){

    let result={hold:initial};

    for(let now=from;now<=until;now+=150){

        result=measure.advanceCapture(
            result.hold,input,now
        );
    }

    return result;
}

test("first valid pose starts the three-second countdown",()=>{

    const result=measure.advanceCapture(
        null,sample(),0
    );

    assert.equal(result.seconds,3);
    assert.equal(result.captured,false);
});

test("no capture before three seconds",()=>{

    const result=advance(0,2850);

    assert.equal(result.captured,false);
    assert.equal(result.seconds,1);
});

test("stable pose captures at three seconds",()=>{

    const result=advance();

    assert.equal(result.captured,true);
    assert.equal(result.seconds,0);
    assert(result.hold.observations.length>=5);
});

test("countdown progresses from 3 to 2 to 1",()=>{

    assert.equal(advance(0,0).seconds,3);
    assert.equal(advance(0,1050).seconds,2);
    assert.equal(advance(0,2100).seconds,1);
});

test("movement resets the countdown",()=>{

    const first=advance(0,1500);

    const result=measure.advanceCapture(
        first.hold,
        sample({anchor:[0.4,0.3,0.4,0.5]}),
        1650
    );

    assert.equal(result.seconds,3);
    assert.equal(result.captured,false);
    assert.equal(result.moved,true);
});

test("invalid pose cancels the hold",()=>{

    const first=advance(0,1500);

    const result=measure.advanceCapture(
        first.hold,
        sample({ok:false,reason:"visibility"}),
        1650
    );

    assert.equal(result.hold,null);
    assert.equal(result.seconds,null);
    assert.equal(result.captured,false);
});

test("camera frame interruption resets the hold",()=>{

    const first=advance(0,1500);

    const result=measure.advanceCapture(
        first.hold,sample(),2400
    );

    assert.equal(result.seconds,3);
    assert.equal(result.captured,false);
});

test("side landmark change resets the hold",()=>{

    const first=advance(0,1500);

    const result=measure.advanceCapture(
        first.hold,
        sample({trackedSide:12}),
        1650
    );

    assert.equal(result.seconds,3);
    assert.equal(result.captured,false);
});

test("scan mode change resets the hold",()=>{

    const first=advance(0,1500);

    const result=measure.advanceCapture(
        first.hold,
        sample({mode:"full"}),
        1650
    );

    assert.equal(result.seconds,3);
    assert.equal(result.captured,false);
});

test("invalid landmark coordinates rejected",()=>{

    const result=measure.advanceCapture(
        null,
        sample({anchor:[0.2,NaN,0.4]}),
        0
    );

    assert.equal(result.hold,null);
    assert.equal(result.captured,false);
});

test("front and side holds are independent",()=>{

    const front=advance();

    assert.equal(front.captured,true);

    const side=measure.advanceCapture(
        null,sample({trackedSide:12}),3150
    );

    assert.equal(side.seconds,3);
    assert.equal(side.captured,false);

    const complete=advance(
        3300,
        6150,
        sample({trackedSide:12}),
        side.hold
    );

    assert.equal(complete.captured,true);
});

test("multiple people invalidate capture continuity",()=>{

    const front=sample();

    const result=measure.continuity(
        front,
        {ok:false,reason:"multiple"},
        1500,
        1400
    );

    assert.equal(result.keep,false);
});

test("capture summary still uses multiple observations",()=>{

    const result=advance();

    const summary=measure.summarizeCapture(
        result.hold.observations
    );

    assert.equal(summary.shoulderSpan,0.3);
    assert.equal(summary.torsoSpan,0.4);
});
