
const {PNG}=require("pngjs");
const zlib=require("node:zlib");

const MAX_BYTES=524288;
const MAX_DIMENSION=768;

function invalid(message){

    const error=new Error(message);
    error.code="22023";
    throw error;
}

function validId(value){

    return typeof value==="string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function stagingEnabled(env=process.env){

    try{

        if (env.JCN_PRODUCT_REVIEWS_PRODUCTION_ENABLED === "true" &&
            env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
            env.NODE_ENV === "production" && env.JCN_STAGING_LOCAL_ONLY !== "true" &&
            new URL(env.SUPABASE_URL).origin === "https://wxnhqntrydzzwzwrqghk.supabase.co") {
            return true;
        }

        return new URL(env.SUPABASE_URL).origin===
            "https://zyjjnskkwiittzrjlode.supabase.co" &&
            env.JCN_STAGING_LOCAL_ONLY==="true" &&
            env.NODE_ENV!=="production" &&
            !env.VERCEL;

    }catch{
        return false;
    }
}

function normalizePhoto(photo){

    if(!photo ||
        photo.mime!=="image/png" ||
        typeof photo.base64!=="string" ||
        photo.base64.length<4 ||
        photo.base64.length>699052 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(photo.base64)){

        invalid("Invalid compressed review photo.");
    }

    const input=Buffer.from(photo.base64,"base64");

    if(input.length>MAX_BYTES ||
        input.length<33 ||
        input.toString("base64")!==photo.base64 ||
        input.subarray(0,8).toString("hex")!==
            "89504e470d0a1a0a"){

        invalid("Invalid PNG image.");
    }

    const width=input.readUInt32BE(16);
    const height=input.readUInt32BE(20);
    const depth=input[24];
    const color=input[25];

    if(input.readUInt32BE(8)!==13 ||
        input.toString("ascii",12,16)!=="IHDR" ||
        width<1 || height<1 ||
        width>MAX_DIMENSION ||
        height>MAX_DIMENSION ||
        depth!==8 ||
        ![2,6].includes(color) ||
        input[26]!==0 ||
        input[27]!==0 ||
        input[28]!==0){

        invalid("Use a resized RGB or RGBA PNG photo.");
    }

    let offset=8;
    let chunks=0;
    let ended=false;
    const compressed=[];

    while(offset+12<=input.length){

        const length=input.readUInt32BE(offset);

        const type=input.toString(
            "ascii",offset+4,offset+8
        );

        const next=offset+12+length;

        if(next>input.length ||
            ++chunks>128 ||
            !["IHDR","IDAT","IEND"].includes(type) ||
            (type==="IHDR" && offset!==8)){

            invalid("Unsupported or malformed PNG structure.");
        }

        if(type==="IDAT"){

            compressed.push(
                input.subarray(offset+8,offset+8+length)
            );
        }

        offset=next;

        if(type==="IEND"){

            if(length!==0 || offset!==input.length){
                invalid("Invalid PNG ending.");
            }

            ended=true;
            break;
        }
    }

    if(!ended || !compressed.length){
        invalid("Incomplete PNG photo.");
    }

    try{

        const channels=color===6?4:3;

        const expected=height*(width*channels+1);

        const raw=zlib.inflateSync(
            Buffer.concat(compressed),
            {maxOutputLength:expected}
        );

        if(raw.length!==expected){
            invalid("Invalid PNG pixel data.");
        }

        const decoded=PNG.sync.read(input,{
            checkCRC:true
        });

        if(decoded.width!==width ||
            decoded.height!==height ||
            decoded.data.length!==width*height*4){

            invalid("Invalid decoded photo.");
        }

        const output=PNG.sync.write({
            width,
            height,
            data:decoded.data
        },{
            colorType:2,
            inputColorType:6,
            bitDepth:8,
            deflateLevel:9
        });

        if(output.length>MAX_BYTES){
            invalid("Photo is too large after compression.");
        }

        return {
            mime:"image/png",
            base64:output.toString("base64")
        };

    }catch(error){

        if(error.code==="22023") throw error;

        invalid("Photo could not be decoded safely.");
    }
}

function validateSubmission(body){

    if(!body ||
        !validId(body.order_id) ||
        !validId(body.product_id) ||
        !Number.isInteger(body.rating) ||
        body.rating<1 ||
        body.rating>5){

        invalid("Invalid order, product or star rating.");
    }

    const comment=body.comment??"";
    const photos=body.photos??[];

    if(typeof comment!=="string" ||
        Array.from(comment).length>2000 ||
        !Array.isArray(photos) ||
        photos.length>5){

        invalid("Invalid comment or photo count.");
    }

    return {
        order_id:body.order_id,
        product_id:body.product_id,
        rating:body.rating,
        comment:comment.trim(),
        photos:photos.map(normalizePhoto)
    };
}

function reviewableProducts(order,previous=[]){

    if(!order ||
        String(order.status||"").trim().toLowerCase()
            !=="completed" ||
        String(order.payment_status||"").trim().toLowerCase()
            !=="paid" ||
        !Array.isArray(order.inventory_items)){

        return [];
    }

    const reviewed=new Set(
        previous.map(row=>String(row.product_id))
    );

    const products=new Map();

    for(const item of order.inventory_items){

        if(!validId(item?.product_id) ||
            !Number.isInteger(item.quantity) ||
            item.quantity<1){

            continue;
        }

        const id=item.product_id;

        const current=products.get(id);

        if(current){

            current.quantity+=item.quantity;

        }else{

            products.set(id,{
                product_id:id,
                title:String(item.title||"Purchased product"),
                quantity:item.quantity,
                already_reviewed:reviewed.has(id)
            });
        }
    }

    return [...products.values()];
}

module.exports={
    validId,
    stagingEnabled,
    normalizePhoto,
    validateSubmission,
    reviewableProducts
};
