
(function(root){

    const MAX_BYTES=524288;
    const MAX_FILES=5;
    const MAX_INPUT_BYTES=8*1024*1024;

    function eligible(order){

        return String(order?.status||"")
            .trim().toLowerCase()==="completed" &&
            String(order?.payment_status||"")
            .trim().toLowerCase()==="paid";
    }

    function validateReview(rating,comment,photos){

        if(!Number.isInteger(rating) ||
            rating<1 || rating>5){
            throw Error("Select a rating from 1 to 5 stars.");
        }

        if(typeof comment!=="string" ||
            Array.from(comment).length>2000){
            throw Error("Comment must be 2000 characters or less.");
        }

        if(!Array.isArray(photos) ||
            photos.length>MAX_FILES){
            throw Error("Choose up to five photos.");
        }
    }

    function cleanPng(input){

        const bytes=new Uint8Array(input);
        const signature=[137,80,78,71,13,10,26,10];

        if(bytes.length<33 ||
            !signature.every((n,i)=>bytes[i]===n)){
            throw Error("Invalid PNG image.");
        }

        const view=new DataView(
            bytes.buffer,
            bytes.byteOffset,
            bytes.byteLength
        );

        const parts=[bytes.slice(0,8)];

        let offset=8;
        let ended=false;
        let hasData=false;

        while(offset+12<=bytes.length){

            const length=view.getUint32(offset);

            const type=String.fromCharCode(
                ...bytes.subarray(offset+4,offset+8)
            );

            const end=offset+12+length;

            if(end>bytes.length){
                throw Error("Malformed PNG image.");
            }

            if(["IHDR","IDAT","IEND"].includes(type)){

                parts.push(bytes.slice(offset,end));

            }else if(
                type[0]===type[0].toUpperCase()
            ){

                throw Error("Unsupported PNG format.");
            }

            if(type==="IDAT") hasData=true;

            offset=end;

            if(type==="IEND"){

                if(length!==0 ||
                    offset!==bytes.length){
                    throw Error("Invalid PNG ending.");
                }

                ended=true;
                break;
            }
        }

        if(!ended || !hasData){
            throw Error("Incomplete PNG image.");
        }

        const output=new Uint8Array(
            parts.reduce((sum,part)=>sum+part.length,0)
        );

        let position=0;

        for(const part of parts){

            output.set(part,position);
            position+=part.length;
        }

        return output;
    }

    function bytesToBase64(bytes){

        let binary="";

        for(let offset=0;
            offset<bytes.length;
            offset+=8192){

            binary+=String.fromCharCode(
                ...bytes.subarray(offset,offset+8192)
            );
        }

        return btoa(binary);
    }

    async function preparePhoto(file){

        if(!file ||
            !["image/jpeg","image/png","image/webp"]
                .includes(file.type) ||
            file.size<1 ||
            file.size>MAX_INPUT_BYTES){

            throw Error(
                "Use a JPEG, PNG or WebP image up to 8 MB."
            );
        }

        const imageUrl=URL.createObjectURL(file);

        try{

            const image=new Image();
            image.src=imageUrl;

            await image.decode();

            if(!image.naturalWidth ||
                !image.naturalHeight ||
                image.naturalWidth*
                image.naturalHeight>20000000){

                throw Error("Photo dimensions are too large.");
            }

            const canvas=document.createElement("canvas");

            let dimension=768;

            while(dimension>=128){

                const ratio=Math.min(
                    1,
                    dimension/Math.max(
                        image.naturalWidth,
                        image.naturalHeight
                    )
                );

                canvas.width=Math.max(
                    1,Math.round(image.naturalWidth*ratio)
                );

                canvas.height=Math.max(
                    1,Math.round(image.naturalHeight*ratio)
                );

                const context=canvas.getContext("2d",{
                    alpha:false
                });

                if(!context){
                    throw Error("Photo processing unavailable.");
                }

                context.fillStyle="#ffffff";

                context.fillRect(
                    0,0,canvas.width,canvas.height
                );

                context.drawImage(
                    image,
                    0,0,canvas.width,canvas.height
                );

                const blob=await new Promise(
                    resolve=>canvas.toBlob(
                        resolve,"image/png"
                    )
                );

                if(!blob){
                    throw Error("Photo conversion failed.");
                }

                const bytes=cleanPng(
                    await blob.arrayBuffer()
                );

                if(bytes.length<=MAX_BYTES){

                    return {
                        mime:"image/png",
                        base64:bytesToBase64(bytes)
                    };
                }

                dimension=Math.floor(dimension*0.75);
            }

            throw Error(
                "Unable to compress photo. Choose a smaller image."
            );

        }finally{

            URL.revokeObjectURL(imageUrl);
        }
    }

    function escapeText(value){

        return String(value??"").replace(
            /[&<>"']/g,
            char=>({
                "&":"&amp;",
                "<":"&lt;",
                ">":"&gt;",
                '"':"&quot;",
                "'":"&#39;"
            })[char]
        );
    }

    async function open(order,apiRoot){

        if(!eligible(order)) return;

        const token=localStorage.getItem("customerToken");

        if(!token){
            throw Error("Please log in again.");
        }

        async function request(path,body){

            if(localStorage.getItem("customerToken")!==token){
                throw Error("Customer session changed.");
            }

            const response=await fetch(
                apiRoot+path,{
                    method:body?"POST":"GET",
                    headers:{
                        Authorization:"Bearer "+token,
                        "Content-Type":"application/json"
                    },
                    ...(body?{
                        body:JSON.stringify(body)
                    }:{}),
                    cache:"no-store"
                }
            );

            const data=await response.json();

            if(!response.ok || !data.success){

                throw Error(
                    data.message || "Review request failed."
                );
            }

            return data;
        }

        const data=await request(
            "/api/customer/product-reviews/eligible"+
            "?order_id="+encodeURIComponent(order.id)
        );

        const products=Array.isArray(data.products)
            ? data.products.filter(
                row=>!row.already_reviewed
            )
            : [];

        if(!products.length){

            await Swal.fire({
                icon:"info",
                title:"No products to review",
                text:"Eligible products may already have been reviewed."
            });

            return;
        }

        let rating=0;
        let photos=[];
        let processing=false;
        let generation=0;
        let submitting=false;

        const result=await Swal.fire({

            title:"Rate Product",

            html:
                '<div style="text-align:left;">'+
                '<label for="jcnReviewProduct">Product</label>'+
                '<select id="jcnReviewProduct" '+
                'class="swal2-select" style="width:100%;margin:8px 0;"></select>'+

                '<p style="margin:14px 0 4px;">Your rating</p>'+
                '<div id="jcnReviewStars" role="group" '+
                'aria-label="Product rating" '+
                'style="display:flex;justify-content:center;gap:6px;"></div>'+

                '<p id="jcnReviewRatingText" style="text-align:center;" '+
                'aria-live="polite">Select your rating</p>'+

                '<label for="jcnReviewComment">Comment (optional)</label>'+
                '<textarea id="jcnReviewComment" maxlength="2000" '+
                'class="swal2-textarea" '+
                'style="width:100%;margin:8px 0;" '+
                'placeholder="Share your experience..."></textarea>'+

                '<p id="jcnReviewCount">0 / 2000</p>'+

                '<label for="jcnReviewPhotos">Product photos (optional)</label>'+
                '<input id="jcnReviewPhotos" type="file" multiple '+
                'accept="image/jpeg,image/png,image/webp" '+
                'style="display:block;max-width:100%;margin:10px 0;">'+

                '<div id="jcnReviewPreview" style="display:flex;'+
                'flex-wrap:wrap;gap:8px;"></div>'+

                '<p id="jcnReviewPhotoStatus" role="status">'+
                'Up to 5 photos. Photos will be compressed.</p>'+
                '</div>',

            showCancelButton:true,
            confirmButtonText:"Submit Review",
            cancelButtonText:"Cancel",
            showLoaderOnConfirm:true,

            allowOutsideClick:()=>!processing &&
                !submitting && !Swal.isLoading(),

            allowEscapeKey:()=>!submitting,

            customClass:{
                popup:"jcn-popup",
                confirmButton:"jcn-confirm-btn",
                cancelButton:"jcn-cancel-btn"
            },

            didOpen:()=>{

                const popup=Swal.getPopup();

                const find=id=>
                    popup.querySelector("#"+id);

                const productSelect=find("jcnReviewProduct");
                const stars=find("jcnReviewStars");
                const comment=find("jcnReviewComment");
                const input=find("jcnReviewPhotos");
                const preview=find("jcnReviewPreview");
                const status=find("jcnReviewPhotoStatus");

                for(const product of products){

                    productSelect.add(new Option(
                        product.title,
                        product.product_id
                    ));
                }

                function refreshButton(){

                    if(rating>0 &&
                        !processing &&
                        !submitting){

                        Swal.enableConfirmButton();

                    }else{

                        Swal.disableConfirmButton();
                    }
                }

                for(let n=1;n<=5;n++){

                    const button=
                        document.createElement("button");

                    button.type="button";
                    button.textContent="\u2605";
                    button.dataset.rating=String(n);

                    button.setAttribute(
                        "aria-label",n+" star rating"
                    );

                    button.setAttribute(
                        "aria-pressed","false"
                    );

                    button.style.cssText=
                        "font-size:34px;background:none;"+
                        "border:0;cursor:pointer;color:#888;";

                    button.addEventListener("click",()=>{

                        if(submitting) return;

                        rating=n;

                        for(const item of stars.children){

                            const selected=
                                Number(item.dataset.rating)
                                <=rating;

                            item.style.color=selected
                                ? "#d4af37"
                                : "#888";

                            item.setAttribute(
                                "aria-pressed",
                                String(
                                    Number(item.dataset.rating)
                                    ===rating
                                )
                            );
                        }

                        find("jcnReviewRatingText").textContent=
                            ["","Poor","Fair","Good",
                                "Very Good","Excellent"][rating];

                        refreshButton();
                    });

                    stars.append(button);
                }

                comment.addEventListener("input",()=>{

                    find("jcnReviewCount").textContent=
                        Array.from(comment.value).length+
                        " / 2000";
                });

                function renderPhotos(){

                    preview.replaceChildren();

                    photos.forEach((photo,index)=>{

                        const card=
                            document.createElement("div");

                        card.style.cssText=
                            "display:flex;flex-direction:column;"+
                            "gap:4px;width:78px;";

                        const img=
                            document.createElement("img");

                        img.src="data:image/png;base64,"+
                            photo.base64;

                        img.alt="Review photo "+(index+1);

                        img.style.cssText=
                            "width:78px;height:78px;"+
                            "object-fit:cover;border-radius:6px;";

                        const remove=
                            document.createElement("button");

                        remove.type="button";
                        remove.textContent="Remove";
                        remove.disabled=processing||submitting;

                        remove.addEventListener("click",()=>{

                            if(processing||submitting) return;

                            photos.splice(index,1);
                            renderPhotos();

                            status.textContent=
                                photos.length+" / 5 photos";
                        });

                        card.append(img,remove);
                        preview.append(card);
                    });
                }

                input.addEventListener("change",async()=>{

                    const files=Array.from(input.files||[]);

                    input.value="";

                    if(processing || submitting) return;

                    if(photos.length+files.length>MAX_FILES){

                        status.textContent=
                            "Maximum five photos.";

                        return;
                    }

                    const job=++generation;

                    processing=true;
                    input.disabled=true;

                    refreshButton();
                    renderPhotos();

                    status.textContent=
                        "Preparing photos...";

                    try{

                        const prepared=[];

                        for(const file of files){

                            prepared.push(
                                await preparePhoto(file)
                            );

                            if(job!==generation) return;
                        }

                        if(job===generation){

                            photos.push(...prepared);

                            status.textContent=
                                photos.length+" / 5 photos ready";
                        }

                    }catch(error){

                        if(job===generation){
                            status.textContent=error.message;
                        }

                    }finally{

                        if(job===generation){

                            processing=false;
                            input.disabled=false;

                            renderPhotos();
                            refreshButton();
                        }
                    }
                });

                refreshButton();
            },

            willClose:()=>{

                generation++;
            },

            preConfirm:async()=>{

                try{

                    if(processing){
                        throw Error(
                            "Please finish processing your photos."
                        );
                    }

                    const popup=Swal.getPopup();

                    const productId=popup.querySelector(
                        "#jcnReviewProduct"
                    ).value;

                    const comment=popup.querySelector(
                        "#jcnReviewComment"
                    ).value;

                    validateReview(rating,comment,photos);

                    if(!products.some(
                        item=>item.product_id===productId
                    )){
                        throw Error("Select a purchased product.");
                    }

                    submitting=true;

                    popup.querySelectorAll(
                        "input,textarea,select,button"
                    ).forEach(element=>{
                        element.disabled=true;
                    });

                    return await request(
                        "/api/customer/product-reviews",
                        {
                            order_id:String(order.id),
                            product_id:productId,
                            rating,
                            comment:comment.trim(),
                            photos
                        }
                    );

                }catch(error){

                    Swal.showValidationMessage(
                        escapeText(error.message)
                    );

                    return false;

                }finally{

                    submitting=false;

                    const popup=Swal.getPopup();

                    popup?.querySelectorAll(
                        "input,textarea,select,button"
                    ).forEach(element=>{
                        element.disabled=false;
                    });
                }
            }
        });

        photos=[];

        if(result.isConfirmed &&
            result.value?.success){

            await Swal.fire({
                icon:"success",
                title:"Review Submitted",
                text:"Thank you for sharing your experience."
            });

            return true;
        }

        return false;
    }

    const api={
        eligible,
        validateReview,
        cleanPng,
        open
    };

    if(typeof module==="object" && module.exports){

        module.exports=api;

    }else{

        root.JCNProductReviewUI=api;
    }

})(typeof window!=="undefined"?window:globalThis);
