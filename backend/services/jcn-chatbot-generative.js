
const engine=require(
    "./jcn-chatbot-recommendations"
);

const STYLES=[
    "minimalist",
    "streetwear",
    "sporty",
    "corporate"
];

const GARMENTS=[
    "T-Shirt",
    "Hoodie",
    "Sweatshirt",
    "Polo Shirt"
];

function designContext(intent){

    const message=String(intent.message||"");

    const themes=[
        ["graduation",/\bgraduation\b/i],
        ["school event",/\b(school|class|campus|students)\b/i],
        ["sports team",/\b(team|basketball|volleyball|sports)\b/i],
        ["family event",/\b(family|reunion)\b/i],
        ["birthday",/\bbirthday\b/i],
        ["business",/\b(business|corporate|company)\b/i],
        ["nature",/\b(nature|mountain|ocean|forest)\b/i],
        ["music",/\b(music|band|concert)\b/i],
        ["technology",/\b(technology|coding|computer|tech)\b/i]
    ];

    return {
        style:STYLES.includes(intent.style)
            ?intent.style:"minimalist",

        garment:GARMENTS.includes(intent.category)
            ?intent.category:"T-Shirt",

        theme:themes.find(
            ([name,pattern])=>pattern.test(message)
        )?.[0]||"everyday apparel"
    };
}

function cleanText(value,min,max){

    if(typeof value!=="string"){
        throw Error("Invalid design text.");
    }

    const text=value.trim();
    const length=Array.from(text).length;

    if(length<min ||
        length>max ||
        /[<>{}\u0000-\u001f\u007f]/.test(text) ||
        /https?:\/\/|javascript:|data:/i.test(text)){

        throw Error("Invalid design content.");
    }

    return text;
}

function validateConcept(value){

    if(!value ||
        typeof value!=="object" ||
        Array.isArray(value)){

        throw Error("Invalid design concept.");
    }

    if(Object.keys(value).sort().join(",")!==
        "description,text,title"){

        throw Error("Unexpected design fields.");
    }

    return {
        title:cleanText(value.title,1,60),
        text:cleanText(value.text,1,40),
        description:cleanText(
            value.description,1,240
        ),
        placement:"front"
    };
}

function configured(env){

    return env.JCN_CHATBOT_GENERATIVE_ENABLED==="true" &&
        typeof env.OPENAI_API_KEY==="string" &&
        Boolean(env.OPENAI_API_KEY.trim()) &&
        typeof env.JCN_CHATBOT_AI_MODEL==="string" &&
        /^[a-zA-Z0-9._-]{1,100}$/.test(
            env.JCN_CHATBOT_AI_MODEL
        );
}

async function requestConcept(
    context,
    env,
    fetchImpl
){

    const response=await fetchImpl(
        "https://api.openai.com/v1/responses",
        {
            method:"POST",

            headers:{
                Authorization:
                    "Bearer "+env.OPENAI_API_KEY,

                "Content-Type":"application/json"
            },

            signal:AbortSignal.timeout(8000),

            body:JSON.stringify({

                model:env.JCN_CHATBOT_AI_MODEL,
                store:false,
                max_output_tokens:400,

                instructions:
                    "Create one original, family-friendly "+
                    "apparel typography concept. "+
                    "Return a short title, printable text "+
                    "of at most 40 characters, and a short "+
                    "description of the visual treatment. "+
                    "Do not copy brand logos or protected "+
                    "characters. Avoid personal information, "+
                    "offensive content, URLs, code and "+
                    "claims about products, prices or stock. "+
                    "Use a simple front-print composition. "+
                    "Use plain text only.",

                input:JSON.stringify(context),

                text:{
                    format:{
                        type:"json_schema",
                        name:"jcn_design_concept",
                        strict:true,

                        schema:{
                            type:"object",

                            properties:{
                                title:{type:"string"},
                                text:{type:"string"},
                                description:{type:"string"}
                            },

                            required:[
                                "title",
                                "text",
                                "description"
                            ],

                            additionalProperties:false
                        }
                    }
                }
            })
        }
    );

    if(!response.ok){

        throw Error("AI provider unavailable.");
    }

    const data=await response.json();

    if(data.status!=="completed" ||
        !Array.isArray(data.output)){

        throw Error("Incomplete AI response.");
    }

    const parts=data.output
        .filter(item=>item.type==="message")
        .flatMap(item=>item.content||[]);

    if(parts.some(part=>part.type==="refusal")){

        throw Error("AI design unavailable.");
    }

    const text=parts
        .filter(part=>part.type==="output_text")
        .map(part=>part.text)
        .join("");

    if(!text || text.length>3000){

        throw Error("Invalid AI response.");
    }

    return validateConcept(JSON.parse(text));
}

function createAssistant(){

    let active=0;
    let recent=[];
    const customers=new Map();

    function acquire(customerId,now){

        if(typeof customerId!=="string" ||
            !customerId){

            return false;
        }

        const cutoff=now-60000;

        recent=recent.filter(time=>time>cutoff);

        for(const [key,times] of customers){

            const valid=times.filter(
                time=>time>cutoff
            );

            if(valid.length){

                customers.set(key,valid);

            }else{

                customers.delete(key);
            }
        }

        const previous=customers.get(customerId)||[];

        if(active>=2 ||
            recent.length>=12 ||
            previous.length>=3){

            return false;
        }

        active++;
        recent.push(now);
        customers.set(customerId,[...previous,now]);

        return true;
    }

    return async function enhance(
        products,
        intent,
        {
            customerId,
            env=process.env,
            fetchImpl=globalThis.fetch,
            now=Date.now()
        }={}
    ){

        const base=engine.buildReply(
            products,intent
        );

        if(!intent.design ||
            !base.design_concept){

            return base;
        }

        const fallback={
            ...base,
            design_source:"template"
        };

        if(!configured(env) ||
            !acquire(customerId,now)){

            return fallback;
        }

        try{

            const concept=await requestConcept(
                designContext(intent),
                env,
                fetchImpl
            );

            return {
                ...base,
                mode:"catalog-ai",
                design_source:"generative",
                design_concept:concept,

                reply:[
                    "Suggested design: "+concept.title,
                    concept.description,
                    "Sample text: "+concept.text,
                    "Placement: Front print area.",
                    "AI-generated concept. Customize and review the design before production."
                ].join("\n\n")
            };

        }catch{

            return fallback;

        }finally{

            active--;
        }
    };
}

module.exports={
    designContext,
    validateConcept,
    configured,
    createAssistant,
    enhance:createAssistant()
};
