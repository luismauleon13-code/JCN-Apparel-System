
(function(root){

    const STORAGE_KEY="jcnPendingStudioDesignV1";
    const TTL=10*60*1000;

    function validate(value){

        if(!value ||
            typeof value!=="object" ||
            Array.isArray(value) ||
            value.placement!=="front"){

            throw Error("Unsupported design concept.");
        }

        function text(input,max){

            if(typeof input!=="string"){
                throw Error("Invalid design content.");
            }

            const result=input.trim();

            if(!result ||
                Array.from(result).length>max ||
                /[<>{}\u0000-\u001f\u007f]/.test(result) ||
                /https?:\/\/|javascript:|data:/i.test(result)){

                throw Error("Invalid design content.");
            }

            return result;
        }

        return {
            title:text(value.title,60),
            text:text(value.text,40),
            description:text(value.description,240),
            placement:"front"
        };
    }

    function save(storage,customerId,concept,now=Date.now()){

        if(typeof customerId!=="string" || !customerId){
            throw Error("Customer session required.");
        }

        const record={
            customerId,
            concept:validate(concept),
            createdAt:now,
            expiresAt:now+TTL
        };

        storage.setItem(
            STORAGE_KEY,
            JSON.stringify(record)
        );

        return record;
    }

    function load(storage,customerId,now=Date.now()){

        try{

            const record=JSON.parse(
                storage.getItem(STORAGE_KEY)||"null"
            );

            if(!record) return null;

            if(!customerId ||
                record.customerId!==customerId ||
                !Number.isFinite(record.createdAt) ||
                !Number.isFinite(record.expiresAt) ||
                record.createdAt>now ||
                record.expiresAt<=now ||
                record.expiresAt-record.createdAt!==TTL){

                storage.removeItem(STORAGE_KEY);

                return null;
            }

            return validate(record.concept);

        }catch{

            try{
                storage.removeItem(STORAGE_KEY);
            }catch{}

            return null;
        }
    }

    function clear(storage){

        storage.removeItem(STORAGE_KEY);
    }

    function textColor(garmentColor){

        const dark=/black|navy|maroon|dark|army|fatigue|deep royal/i
            .test(String(garmentColor||""));

        return dark?"#f1d38a":"#202020";
    }

    function canApply(context){

        return Boolean(
            context?.step==="design" &&
            context.productId &&
            context.model &&
            context.validated===true
        );
    }

    const api={
        validate,
        save,
        load,
        clear,
        textColor,
        canApply
    };

    if(typeof module==="object" && module.exports){

        module.exports=api;

    }else{

        root.JCNChatDesign=api;
    }

})(typeof window!=="undefined"?window:globalThis);
