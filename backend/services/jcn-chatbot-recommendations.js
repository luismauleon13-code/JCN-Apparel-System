
const availability=require(
    "../../shared/js/jcn-variant-availability"
);

const sizing=require(
    "../../customer/js/jcn-studio-v2-sizing"
);

function array(value){

    if(Array.isArray(value)) return value;

    try{
        const parsed=JSON.parse(value);
        return Array.isArray(parsed)?parsed:[];
    }catch{
        return [];
    }
}

function price(product,now=new Date()){

    if(product.price==null ||
        product.price==="") return null;

    const base=Number(product.price);

    if(!Number.isFinite(base)||base<0){
        return null;
    }

    const discount=Number(product.sale_percent||0);

    const today=new Intl.DateTimeFormat("en-CA",{
        timeZone:"Asia/Manila",
        year:"numeric",
        month:"2-digit",
        day:"2-digit"
    }).formatToParts(now);

    const part=name=>
        today.find(x=>x.type===name)?.value;

    const date=[
        part("year"),part("month"),part("day")
    ].join("-");

    const end=String(product.sale_end||"").slice(0,10);

    const active=discount>0 &&
        discount<=100 &&
        /^\d{4}-\d{2}-\d{2}$/.test(end) &&
        end>=date;

    return Math.round(
        base*(active?1-discount/100:1)*100
    )/100;
}

function parseIntent(input){

    const message=String(input||"")
        .trim().toLowerCase();

    const support=/\b(track|tracking|paypal|payment|bayad|delivery|shipping|refund|cancel|courier)\b/i.test(message);

    if(support) return null;

    const design=/\b(design|logo|artwork|graphic|typography)\b/i.test(message) &&
        /\b(suggest|recommend|idea|ideas|concept|minimalist|streetwear|sporty|corporate|sample|disenyo)\b/i.test(message);

    const recommendation=/\b(recommend|suggest|available|budget|under|below|affordable|cheap|murang|mura|hanap|products|presyo|magkano|stock)\b/i.test(message);

    const chestMatch=message.match(
        /\b(?:chest|dibdib)\s*(?:circumference)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*cm\b/i
    );

    if(!design && !recommendation && !chestMatch){
        return null;
    }

    const budgetMatch=message.match(
        /(?:under|below|budget(?:\s+of)?|maximum|max|up to|hanggang)\s*[:=]?\s*(?:php|p|\u20b1)?\s*(\d[\d,]*(?:\.\d{1,2})?)/i
    );

    const currencyMatch=message.match(
        /(?:\u20b1|\bphp\s*)(\d[\d,]*(?:\.\d{1,2})?)/i
    );

    const rawBudget=(budgetMatch||currencyMatch)?.[1];

    const budget=rawBudget
        ? Number(rawBudget.replace(/,/g,""))
        : null;

    const category=
        /\bhoodie\b/.test(message)?"Hoodie":
        /\b(?:sweatshirt|crewneck)\b/.test(message)?"Sweatshirt":
        /\bpolo\b/.test(message)?"Polo Shirt":
        /\b(?:t-shirt|tshirt|tee|shirt)\b/.test(message)?"T-Shirt":
        null;

    const sizeMatch=message.match(
        /\bsize\s+(3xl|2xl|xxxl|xxl|xl|xs|s|m|l)\b/i
    );

    let size=sizeMatch?.[1]?.toUpperCase()||null;

    if(size==="XXL")size="2XL";
    if(size==="XXXL")size="3XL";

    const preference=
        /\b(?:slim|fitted)\b/.test(message)?"Slim":
        /\b(?:relaxed|loose|oversized)\b/.test(message)?"Relaxed":
        "Regular";

    return {
        message,
        category,
        budget,
        size,
        chest:chestMatch?Number(chestMatch[1]):null,
        preference,
        design,
        style:
            /\bstreetwear\b/.test(message)?"streetwear":
            /\b(?:sporty|sports|jersey)\b/.test(message)?"sporty":
            /\b(?:corporate|business|professional)\b/.test(message)?"corporate":
            "minimalist"
    };
}

function detectColor(intent,products){

    const colors=[...new Set(
        products.flatMap(p=>array(p.colors))
            .filter(x=>typeof x==="string"&&x.trim())
    )].sort((a,b)=>b.length-a.length);

    const aliases={
        itim:"black",
        puti:"white",
        pula:"red",
        asul:"blue",
        dilaw:"yellow"
    };

    for(const color of colors){

        const escaped=color.toLowerCase()
            .replace(/[.*+?^$(){}|[\]\\]/g,"\\$&");

        if(new RegExp(
            "(^|[^a-z])"+escaped+"($|[^a-z])","i"
        ).test(intent.message)){

            return color;
        }
    }

    for(const [alias,color] of Object.entries(aliases)){

        if(new RegExp("\\b"+alias+"\\b","i")
            .test(intent.message)){

            return color;
        }
    }

    return null;
}

function recommend(products,intent){

    const color=detectColor(intent,products);
    const results=[];

    for(const product of products){

        const unit=price(product);

        if(unit===null) continue;

        if(intent.category &&
            String(product.category).toLowerCase()!==
            intent.category.toLowerCase()){

            continue;
        }

        if(intent.budget!==null &&
            unit>intent.budget){

            continue;
        }

        const colors=array(product.colors)
            .filter(c=>typeof c==="string"&&
                (!color||c.toLowerCase()===color.toLowerCase()));

        const sizes=array(product.sizes);

        if(product.inventory_mode==="variant" &&
            !availability.validMatrix(product)){

            continue;
        }

        const variants=[];

        for(const c of colors){

            const chart=sizes.map(row=>({
                ...row,
                width:Number(row.width),
                length:Number(row.length),
                qty:availability.stock(
                    product,row.size,c
                )
            }));

            if(intent.chest!==null){

                if(intent.chest<50 || intent.chest>180){
                    continue;
                }

                const fit=sizing.estimate(
                    chart,
                    {chest:intent.chest},
                    intent.preference
                );

                if(!fit.size||!fit.available){
                    continue;
                }

                if(intent.size&&fit.size!==intent.size){
                    continue;
                }

                variants.push({
                    size:fit.size,
                    color:c,
                    quantity:availability.stock(
                        product,fit.size,c
                    )
                });

                continue;
            }

            for(const row of chart){

                if(intent.size&&
                    row.size!==intent.size){

                    continue;
                }

                if(row.qty>0){

                    variants.push({
                        size:row.size,
                        color:c,
                        quantity:row.qty
                    });
                }
            }
        }

        if(!variants.length)continue;

        results.push({
            product_id:product.id,
            title:String(product.title),
            category:product.category,
            price:unit,
            stock_basis:
                product.inventory_mode==="variant"
                    ?"exact variant":"shared size stock",
            variants
        });
    }

    return results
        .sort((a,b)=>a.price-b.price||
            a.title.localeCompare(b.title))
        .slice(0,3);
}

function designConcept(style){

    const concepts={
        minimalist:{
            title:"Minimal Typography",
            text:"CREATE",
            description:
                "Clean typography and a small geometric accent.",
            placement:"front"
        },
        streetwear:{
            title:"Urban Expression",
            text:"MAKE YOUR MARK",
            description:
                "Bold typography with a contrasting geometric accent.",
            placement:"front"
        },
        sporty:{
            title:"Active Motion",
            text:"KEEP MOVING",
            description:
                "Athletic lettering with a simple diagonal motif.",
            placement:"front"
        },
        corporate:{
            title:"Professional Identity",
            text:"YOUR BRAND",
            description:
                "Simple brand typography with restrained accents.",
            placement:"front"
        }
    };

    return {...(concepts[style]||concepts.minimalist)};
}

function buildReply(products,intent){

    const results=recommend(products,intent);

    const lines=[];

    if(intent.chest!==null &&
        (intent.chest<50||intent.chest>180)){

        return {
            category:"sizing",
            reply:"Please enter a measured chest circumference between 50 and 180 cm.",
            recommendations:[]
        };
    }

    if(intent.design){

        const concept=designConcept(intent.style);

        lines.push(
            "Suggested design: "+concept.title,
            concept.description,
            "Sample text: "+concept.text,
            "Placement: Front print area."
        );

        return {
            category:"design",
            reply:lines.join("\n"),
            recommendations:results,
            design_concept:concept
        };
    }

    if(!results.length){

        return {
            category:"recommendation",
            reply:
                "No currently available product matches these requirements. "+
                "Try a different budget, garment, color or size. "+
                "I will not substitute an unsuitable size.",
            recommendations:[]
        };
    }

    lines.push(
        intent.chest!==null
            ?"Estimated chart-based size recommendations:"
            :"Available garment recommendations:"
    );

    results.forEach((product,index)=>{

        const grouped=new Map();

        for(const variant of product.variants){

            if(!grouped.has(variant.color)){
                grouped.set(variant.color,[]);
            }

            grouped.get(variant.color).push(variant.size);
        }

        const detail=[...grouped.entries()]
            .slice(0,6)
            .map(([color,sizes])=>
                color+" ("+sizes.join(", ")+")"
            ).join("; ");

        lines.push(
            (index+1)+". "+product.title+
            " - PHP "+product.price.toFixed(2),
            "Available: "+detail,
            "Stock basis: "+product.stock_basis
        );
    });

    lines.push(
        "Garment price only. Printing and delivery may cost extra.",
        "Stock and final prices are checked again at checkout."
    );

    if(intent.chest!==null){

        lines.push(
            "Sizing is an estimate based on your measured chest and selected fit. Confirm with BodyFit and the garment chart."
        );
    }

    return {
        category:intent.chest!==null
            ?"sizing":"recommendation",
        reply:lines.join("\n\n"),
        recommendations:results
    };
}

module.exports={
    price,
    parseIntent,
    recommend,
    designConcept,
    buildReply
};
