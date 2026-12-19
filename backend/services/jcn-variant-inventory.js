
const availability = require(
    "../../shared/js/jcn-variant-availability"
);

// Production tools that do not activate exact stock transactions.
function productionCatalogToolsEnabled(env=process.env){
    try {
        return env.JCN_PRODUCTION_CATALOG_TOOLS_ENABLED === "true" &&
            env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
            env.NODE_ENV === "production" &&
            env.JCN_STAGING_LOCAL_ONLY !== "true" &&
            new URL(env.SUPABASE_URL).origin ===
                "https://wxnhqntrydzzwzwrqghk.supabase.co";
    } catch { return false; }
}

function stagingEnabled(env=process.env){

    try {
        return (
            new URL(env.SUPABASE_URL).origin ===
                "https://zyjjnskkwiittzrjlode.supabase.co" &&
            env.JCN_STAGING_LOCAL_ONLY === "true"
        );
    } catch {
        return false;
    }
}

// B7.11D: exact inventory reads/adjustments for explicitly enabled MAIN-local development.
function mainLocalExactEnabled(env=process.env){
    try {
        return env.JCN_MAIN_VARIANT_EXACT_ENABLED === "true" &&
            env.NODE_ENV === "development" && !env.VERCEL && !env.VERCEL_ENV &&
            env.JCN_STAGING_LOCAL_ONLY !== "true" &&
            new URL(env.SUPABASE_URL).origin === "https://wxnhqntrydzzwzwrqghk.supabase.co";
    } catch { return false; }
}

function exactInventoryEnabled(env=process.env){
    return stagingEnabled(env) || mainLocalExactEnabled(env) ||
        (env.JCN_MAIN_VARIANT_EXACT_ENABLED === "true" && require('./jcn-production-origin.cjs').production(env));
}

async function loadActiveCatalog(
    supabase,env=process.env
){

    if(!exactInventoryEnabled(env)){
        return [];
    }

    const {data,error} = await supabase.rpc(
        "jcn_active_variant_catalog_v1"
    );

    if(error || !Array.isArray(data)){
        throw new Error(
            "Variant inventory could not be verified."
        );
    }

    const ids = new Set();

    for(const item of data){

        if(!item?.product_id ||
            ids.has(String(item.product_id)) ||
            item.inventory_mode !== "variant" ||
            !item.snapshot ||
            !Number.isSafeInteger(item.revision) ||
            item.revision < 0){
            throw new Error(
                "Invalid active inventory record."
            );
        }

        ids.add(String(item.product_id));

        const product = {
            ...item.snapshot,
            inventory_mode:"variant",
            variant_stock:item.variant_stock
        };

        if(!Array.isArray(item.variant_stock) ||
            !availability.validMatrix(product)){
            throw new Error(
                "Variant inventory requires reconciliation."
            );
        }

        const total = product.sizes.reduce(
            (sum,size)=>sum+Number(size.qty),0
        );

        if(total !== Number(product.quantity)){
            throw new Error(
                "Inventory totals do not reconcile."
            );
        }
    }

    return data;
}

async function enrichCatalog(
    products,supabase,env=process.env
){

    if(!exactInventoryEnabled(env)){
        return products;
    }

    const active = await loadActiveCatalog(
        supabase,env
    );

    const records = new Map(
        active.map(row=>[
            String(row.product_id),row
        ])
    );

    return products.map(product=>{

        const entry = records.get(
            String(product.id)
        );

        if(!entry){
            return product;
        }

        // The snapshot owns stock counts. Measurements come from this product's size guide.
        const guide = new Map((Array.isArray(product.sizes) ? product.sizes : [])
            .filter(Boolean).map(row => [row.size, row]));
        const sizes = entry.snapshot.sizes.map(row => {
            const saved = guide.get(row.size);
            if (!saved) return row;
            const result = { ...row };
            for (const key of ["length", "width", "sleeve"]) {
                if (Object.hasOwn(saved, key)) result[key] = saved[key];
            }
            return result;
        });

        return {
            ...product,
            sizes,
            colors:entry.snapshot.colors,
            quantity:entry.snapshot.quantity,
            inventory_mode:"variant",
            variant_stock:entry.variant_stock,
            inventory_revision:entry.revision
        };
    });
}

module.exports = {
    productionCatalogToolsEnabled,
    stagingEnabled,
    mainLocalExactEnabled,
    exactInventoryEnabled,
    loadActiveCatalog,
    enrichCatalog
};
