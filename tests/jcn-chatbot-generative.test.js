
const test=require("node:test");
const assert=require("node:assert/strict");

const {
    designContext,
    validateConcept,
    configured,
    createAssistant
}=require(
    "../backend/services/jcn-chatbot-generative"
);

const engine=require(
    "../backend/services/jcn-chatbot-recommendations"
);

const env={
    JCN_CHATBOT_GENERATIVE_ENABLED:"true",
    OPENAI_API_KEY:"test-key-not-real",
    JCN_CHATBOT_AI_MODEL:"test-model"
};

const intent=engine.parseIntent(
    "Suggest a minimalist design for a school event."
);

const concept={
    title:"Campus Identity",
    text:"CREATE TOGETHER",
    description:"Simple typography with a geometric accent."
};

function successful(value=concept){

    return {
        ok:true,
        json:async()=>({
            status:"completed",
            output:[{
                type:"message",
                content:[{
                    type:"output_text",
                    text:JSON.stringify(value)
                }]
            }]
        })
    };
}

test("AI requires an explicit configuration",()=>{

    assert.equal(configured({}),false);
    assert.equal(configured(env),true);

    assert.equal(configured({
        ...env,
        JCN_CHATBOT_GENERATIVE_ENABLED:"false"
    }),false);
});

test("only approved design context leaves the application",()=>{

    const result=designContext({
        ...intent,
        message:"School event private@example.com order 1234"
    });

    assert.deepEqual(result,{
        style:"minimalist",
        garment:"T-Shirt",
        theme:"school event"
    });
});

test("design output is restricted to safe editable fields",()=>{

    const result=validateConcept(concept);

    assert.equal(result.placement,"front");

    assert.throws(()=>validateConcept({
        ...concept,
        price:100
    }));

    assert.throws(()=>validateConcept({
        ...concept,
        text:"<script>alert(1)</script>"
    }));

    assert.throws(()=>validateConcept({
        ...concept,
        text:"X".repeat(41)
    }));
});

test("disabled provider returns built-in design",async()=>{

    const result=await createAssistant()(
        [],intent,{
            customerId:"customer",
            env:{},
            fetchImpl:async()=>{
                throw Error("Must not call provider.");
            }
        }
    );

    assert.equal(result.design_source,"template");
    assert(result.design_concept.text);
});

test("successful provider returns validated design",async()=>{

    const result=await createAssistant()(
        [],intent,{
            customerId:"private-customer-id",
            env,
            fetchImpl:async(url,options)=>{

                assert.equal(
                    url,
                    "https://api.openai.com/v1/responses"
                );

                const body=JSON.parse(options.body);

                assert.equal(body.store,false);
                assert.equal(
                    body.text.format.strict,true
                );

                assert(!options.body.includes(
                    "private-customer-id"
                ));

                return successful();
            }
        }
    );

    assert.equal(result.mode,"catalog-ai");
    assert.equal(result.design_source,"generative");
    assert.equal(
        result.design_concept.text,
        "CREATE TOGETHER"
    );
});

test("provider error preserves the catalog fallback",async()=>{

    const result=await createAssistant()(
        [],intent,{
            customerId:"customer",
            env,
            fetchImpl:async()=>({ok:false})
        }
    );

    assert.equal(result.design_source,"template");
});

test("invalid provider output falls back safely",async()=>{

    const result=await createAssistant()(
        [],intent,{
            customerId:"customer",
            env,
            fetchImpl:async()=>successful({
                ...concept,
                text:"https://example.com"
            })
        }
    );

    assert.equal(result.design_source,"template");
});

test("incomplete response falls back",async()=>{

    const result=await createAssistant()(
        [],intent,{
            customerId:"customer",
            env,
            fetchImpl:async()=>({
                ok:true,
                json:async()=>({
                    status:"incomplete",
                    output:[]
                })
            })
        }
    );

    assert.equal(result.design_source,"template");
});

test("per-customer AI request limit is enforced",async()=>{

    const assist=createAssistant();

    let requests=0;

    const options={
        customerId:"customer",
        env,
        now:100000,
        fetchImpl:async()=>{

            requests++;
            return successful();
        }
    };

    for(let i=0;i<3;i++){

        const result=await assist(
            [],intent,options
        );

        assert.equal(
            result.design_source,"generative"
        );
    }

    const limited=await assist(
        [],intent,options
    );

    assert.equal(
        limited.design_source,"template"
    );

    assert.equal(requests,3);
});

test("ordinary catalog recommendation never calls AI",async()=>{

    const result=await createAssistant()(
        [],
        engine.parseIntent(
            "Recommend available shirts"
        ),
        {
            customerId:"customer",
            env,
            fetchImpl:async()=>{
                throw Error("Must not call provider.");
            }
        }
    );

    assert.equal(
        result.category,"recommendation"
    );

    assert.equal(
        result.design_source,undefined
    );
});
