
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    stagingEnabled,
    loadActiveCatalog,
    enrichCatalog
} = require(
    "../backend/services/jcn-variant-inventory"
);

const register = require(
    "../backend/routes/jcn-variant-inventory"
);

const staging = {
    SUPABASE_URL:
        "https://zyjjnskkwiittzrjlode.supabase.co",
    JCN_STAGING_LOCAL_ONLY:"true"
};

const productId =
    "00000000-0000-4000-8000-000000000001";

const actorId =
    "00000000-0000-4000-8000-000000000002";

function fixture(){

    return {
        product_id:productId,
        inventory_mode:"variant",
        revision:1,
        snapshot:{
            sizes:[{size:"M",qty:5}],
            colors:["Black","White"],
            quantity:5
        },
        variant_stock:[
            {size:"M",color:"Black",quantity:3},
            {size:"M",color:"White",quantity:2}
        ]
    };
}

function mock(data,error=null){
    return {
        rpc:async()=>({data,error})
    };
}

test("staging environment required",()=>{
    assert.equal(stagingEnabled(staging),true);

    assert.equal(stagingEnabled({
        ...staging,
        SUPABASE_URL:"https://example.com"
    }),false);

    assert.equal(stagingEnabled({
        ...staging,
        JCN_STAGING_LOCAL_ONLY:"false"
    }),false);
});

test("production catalog remains unchanged",async()=>{

    const products = [{id:productId}];

    const output = await enrichCatalog(
        products,
        {rpc:()=>{throw Error("Unexpected RPC");}},
        {}
    );

    assert.equal(output,products);
});

test("legacy products remain unchanged",async()=>{

    const products = [{id:productId,quantity:5}];

    const output = await enrichCatalog(
        products,mock([]),staging
    );

    assert.deepEqual(output,products);
});

test("active catalog uses exact stock snapshot",async()=>{

    const output = await enrichCatalog(
        [{id:productId,quantity:99,title:"Test"}],
        mock([fixture()]),
        staging
    );

    assert.equal(output[0].quantity,5);
    assert.equal(output[0].title,"Test");
    assert.equal(output[0].inventory_mode,"variant");
    assert.equal(output[0].variant_stock[0].quantity,3);
});

test("variant stock preserves product measurements without copying legacy quantities",async()=>{
    const stock = fixture();
    const [product] = await enrichCatalog([{
        id:productId,
        sizes:[{size:"S",qty:20,width:19},{size:"M",qty:99,length:28,width:21,sleeve:9}]
    }],mock([stock]),staging);
    assert.deepEqual(product.sizes,[{size:"M",qty:5,length:28,width:21,sleeve:9}]);
    assert.equal(product.quantity,5);
    assert.deepEqual(stock.snapshot.sizes,[{size:"M",qty:5}]);
});

test("inconsistent variant stock rejected",async()=>{

    const row = fixture();

    row.variant_stock[0].quantity=99;

    await assert.rejects(
        ()=>loadActiveCatalog(mock([row]),staging)
    );
});

test("draft stock cannot be exposed",async()=>{

    const row = fixture();

    row.inventory_mode="legacy";

    await assert.rejects(
        ()=>loadActiveCatalog(mock([row]),staging)
    );
});

test("database read failures do not fall back",async()=>{

    await assert.rejects(
        ()=>loadActiveCatalog(
            mock(null,{message:"Database unavailable"}),
            staging
        )
    );
});

function routeHarness(supabase,env=staging){

    const routes = new Map();

    const auth = ()=>{};
    const roleGate = ()=>{};

    const app = {
        get:(path,...handlers)=>
            routes.set("GET "+path,handlers),

        post:(path,...handlers)=>
            routes.set("POST "+path,handlers)
    };

    register({
        app,supabase,env,
        verifyStaffToken:auth,
        allowRoles:(...roles)=>{
            assert.deepEqual(
                roles,["inventory_staff","admin"]
            );
            return roleGate;
        }
    });

    for(const handlers of routes.values()){
        assert.equal(handlers[1],auth);
        assert.equal(handlers[2],roleGate);
    }

    return routes;
}

function response(){

    return {
        statusCode:200,
        set(){},
        status(code){
            this.statusCode=code;
            return this;
        },
        json(body){
            this.body=body;
            return this;
        }
    };
}

test("all staff routes have authentication and role gates",()=>{

    const routes=routeHarness(mock([]));

    assert.equal(routes.size,3);
});

test("non-staging adjustment blocked before handler",()=>{

    const routes=routeHarness(mock([]),{});

    const handlers=routes.get(
        "POST /api/inventory/variant-stock/:id/adjust"
    );

    const res=response();

    handlers[0]({},res,()=>{
        throw Error("Unexpected continuation");
    });

    assert.equal(res.statusCode,503);
});

test("invalid adjustment rejected before RPC",async()=>{

    const routes=routeHarness({
        rpc:()=>{throw Error("Unexpected RPC");}
    });

    const handlers=routes.get(
        "POST /api/inventory/variant-stock/:id/adjust"
    );

    const res=response();

    await handlers.at(-1)({
        params:{id:productId},
        staff:{id:actorId},
        body:{amount:-1}
    },res);

    assert.equal(res.statusCode,400);
});

test("adjustment uses authenticated actor, not request actor",async()=>{

    let captured;

    const routes=routeHarness({
        rpc:async(name,args)=>{
            captured=args;
            return {
                data:{success:true},
                error:null
            };
        }
    });

    const handlers=routes.get(
        "POST /api/inventory/variant-stock/:id/adjust"
    );

    const res=response();

    await handlers.at(-1)({
        params:{id:productId},
        staff:{id:actorId},
        body:{
            size:"M",
            color:"Black",
            mode:"add",
            amount:2,
            revision:1,
            expected:3,
            reason:"Delivery",
            actorId:productId
        }
    },res);

    assert.equal(captured.p_actor_id,actorId);
    assert.equal(res.body.success,true);
});
