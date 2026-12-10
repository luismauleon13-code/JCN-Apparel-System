
const test=require("node:test");
const assert=require("node:assert/strict");

const sizing=require(
    "../customer/js/jcn-studio-v2-sizing"
);

const chart=[
    {size:"S",width:19,length:26,qty:3},
    {size:"M",width:20,length:27,qty:5},
    {size:"L",width:22,length:28,qty:0},
    {size:"XL",width:24,length:29,qty:2}
];

function estimate(input={}){
    return sizing.estimateAssisted(
        chart,
        {
            pairValid:true,
            measuredChest:96,
            preference:"Regular",
            ...input
        }
    );
}

test("regular fit uses circumference plus allowance",()=>{
    const r=estimate();
    assert.equal(r.targetCm,53);
    assert.equal(r.size,"L");
});

test("slim fit applies smaller allowance",()=>{
    assert.equal(
        estimate({preference:"Slim"}).targetCm,
        51
    );
});

test("relaxed fit applies larger allowance",()=>{
    assert.equal(
        estimate({preference:"Relaxed"}).targetCm,
        56
    );
});

test("size recommendation is not upsized just for stock",()=>{
    const r=estimate();
    assert.equal(r.size,"L");
    assert.equal(r.available,false);
});

test("selected color stock controls availability",()=>{
    const white=chart.map(r=>({
        ...r,
        qty:r.size==="L"?8:r.qty
    }));

    const r=sizing.estimateAssisted(white,{
        pairValid:true,
        measuredChest:96,
        preference:"Regular"
    });

    assert.equal(r.size,"L");
    assert.equal(r.available,true);
});

test("unreliable camera pair rejected",()=>{
    assert.equal(
        estimate({pairValid:false}).reason,
        "scan-quality"
    );
});

test("invalid chest measurements rejected",()=>{
    for(const value of [null,NaN,49,181,"96"]){
        assert.equal(
            estimate({measuredChest:value}).reason,
            "measurement"
        );
    }
});

test("measurement outside garment chart rejected",()=>{
    assert.equal(
        estimate({measuredChest:180}).reason,
        "range"
    );
});

test("missing garment chart rejected",()=>{
    assert.equal(
        sizing.estimateAssisted([],{
            pairValid:true,
            measuredChest:96,
            preference:"Regular"
        }).reason,
        "chart"
    );
});

test("manual flat garment width still takes priority",()=>{
    const r=sizing.estimate(
        chart,
        {shirtWidth:50,chest:160},
        "Regular"
    );

    assert.equal(r.size,"M");
    assert.equal(r.method,"flat width");
});

test("camera without physical circumference cannot estimate automatically",()=>{
    assert.equal(
        sizing.estimateScan(chart,null,{}).reason,
        "calibration"
    );
});
