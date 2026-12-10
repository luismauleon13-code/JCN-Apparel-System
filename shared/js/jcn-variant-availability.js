
(function(root,factory){
    const api = factory();

    if(typeof module !== "undefined" && module.exports){
        module.exports = api;
    }else{
        root.JCNVariantAvailability = api;
    }
})(globalThis,function(){

    function list(value){
        if(typeof value === "string"){
            try{
                value = JSON.parse(value);
            }catch{
                return [];
            }
        }

        return Array.isArray(value) ? value : [];
    }

    function qty(value){
        const n = Number(value);

        return Number.isSafeInteger(n) && n >= 0
            ? n : 0;
    }

    function colors(product){
        return list(product?.colors).filter(
            color => typeof color === "string" &&
                color.trim()
        );
    }

    function configuredSizes(product){
        return list(product?.sizes).filter(
            item => item &&
                typeof item.size === "string" &&
                item.size.trim()
        );
    }

    function exact(product){
        return product?.inventory_mode === "variant";
    }

    function validMatrix(product){

        if(!exact(product)) return false;

        const sizeRows = configuredSizes(product);
        const colorRows = colors(product);
        const matrix = list(product.variant_stock);

        if(!sizeRows.length || !colorRows.length ||
            matrix.length !== sizeRows.length * colorRows.length){
            return false;
        }

        const keys = new Set();

        for(const row of matrix){

            if(!row ||
                !sizeRows.some(s => s.size === row.size) ||
                !colorRows.includes(row.color) ||
                !Number.isSafeInteger(row.quantity) ||
                row.quantity < 0){
                return false;
            }

            const key = JSON.stringify([
                row.size,
                row.color
            ]);

            if(keys.has(key)) return false;

            keys.add(key);
        }

        return sizeRows.every(size =>
            matrix.filter(row => row.size === size.size)
                .reduce((n,row) => n + row.quantity,0)
                === qty(size.qty)
        );
    }

    function stock(product,size,color){

        const entry = configuredSizes(product).find(
            row => row.size === size
        );

        if(!entry) return 0;

        if(color !== undefined &&
            !colors(product).includes(color)){
            return 0;
        }

        // Draft allocations must never become live inventory.
        if(!exact(product)){
            return qty(entry.qty);
        }

        // Fail closed when exact inventory is incomplete.
        if(!validMatrix(product)){
            return 0;
        }

        if(color === undefined){
            return qty(entry.qty);
        }

        const row = product.variant_stock.find(
            item => item.size === size &&
                item.color === color
        );

        return row ? row.quantity : 0;
    }

    function sizes(product){
        return configuredSizes(product).map(row => ({
            ...row,
            qty:stock(product,row.size)
        }));
    }

    function remaining(
        product,size,color,items,skip=-1
    ){
        const used = list(items).reduce((total,row,index) => {

            if(index === skip || row.size !== size){
                return total;
            }

            if(exact(product) && row.color !== color){
                return total;
            }

            return total + qty(row.quantity);
        },0);

        return Math.max(
            0,
            stock(product,size,color) - used
        );
    }

    return Object.freeze({
        colors,
        sizes,
        stock,
        exact,
        validMatrix,
        remaining
    });
});
