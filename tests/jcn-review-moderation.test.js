
const test=require("node:test");
const assert=require("node:assert/strict");

const register=require(
    "../backend/routes/jcn-admin-product-reviews"
);

const {validateAction}=register;

test("hide action validated",()=>{

    assert.deepEqual(
        validateAction({
            expected:"visible",
            visibility:"hidden",
            reason:" Spam "
        }),
        {
            expected:"visible",
            visibility:"hidden",
            reason:"Spam"
        }
    );
});

test("restore action validated",()=>{

    assert.equal(
        validateAction({
            expected:"hidden",
            visibility:"visible",
            reason:"Reviewed again"
        }).visibility,
        "visible"
    );
});

test("empty reason rejected",()=>{

    assert.throws(()=>validateAction({
        expected:"visible",
        visibility:"hidden",
        reason:" "
    }));
});

test("invalid state transition rejected",()=>{

    assert.throws(()=>validateAction({
        expected:"visible",
        visibility:"visible",
        reason:"Test"
    }));
});

test("original rating not accepted as moderation update",()=>{

    const result=validateAction({
        expected:"visible",
        visibility:"hidden",
        reason:"Spam",
        rating:5,
        comment:"Replacement comment"
    });

    assert.equal(result.rating,undefined);
    assert.equal(result.comment,undefined);
});

test("all four routes require staff auth and admin role",()=>{

    const routes=[];
    const auth=()=>{};
    const gate=()=>{};

    register({
        app:{
            get:(path,...handlers)=>routes.push(handlers),
            patch:(path,...handlers)=>routes.push(handlers)
        },
        supabase:{},
        verifyStaffToken:auth,
        allowRoles:(...roles)=>{

            assert.deepEqual(roles,["admin"]);

            return gate;
        },
        env:{}
    });

    assert.equal(routes.length,4);

    for(const handlers of routes){

        assert.equal(handlers[1],auth);
        assert.equal(handlers[2],gate);
    }
});
