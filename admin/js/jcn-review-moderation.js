
(function(){

    if(!["localhost","127.0.0.1"].includes(location.hostname)){
        return;
    }

    const apiRoot=location.port==="5500"
        ? "http://127.0.0.1:5000" : "";

    const base="/api/admin/product-reviews";

    function node(tag,text){

        const el=document.createElement(tag);

        if(text!==undefined){
            el.textContent=String(text);
        }

        return el;
    }

    function button(text,action){

        const el=node("button",text);

        el.type="button";

        el.style.cssText=
            "padding:8px 12px;border-radius:7px;"+
            "border:1px solid #b99a43;background:transparent;"+
            "color:inherit;cursor:pointer;";

        el.addEventListener("click",action);

        return el;
    }

    async function request(path,body,photo=false){

        const token=localStorage.getItem("adminToken");

        if(!token){
            throw Error("Admin login required.");
        }

        const response=await fetch(apiRoot+path,{
            method:body?"PATCH":"GET",
            headers:{
                Authorization:"Bearer "+token,
                "Content-Type":"application/json"
            },
            ...(body?{body:JSON.stringify(body)}:{}),
            cache:"no-store"
        });

        if(photo){

            if(!response.ok ||
                !response.headers.get("Content-Type")
                    ?.startsWith("image/png")){
                throw Error("Photo unavailable.");
            }

            return response.blob();
        }

        const data=await response.json();

        if(!response.ok || !data.success){
            throw Error(
                data.message||"Review request failed."
            );
        }

        return data;
    }

    const dateFormat=new Intl.DateTimeFormat(
        "en-PH",{
            timeZone:"Asia/Manila",
            dateStyle:"medium",
            timeStyle:"short"
        }
    );

    function date(value){

        const parsed=new Date(value);

        return Number.isNaN(parsed.getTime())
            ? "" : dateFormat.format(parsed);
    }

    function mount(){

        if(document.getElementById("jcnAdminReviews")){
            return;
        }

        const host=document.getElementById("jcnAdminModuleHost");
        if(!host || document.documentElement.dataset.jcnAdminView!=="reviews") return;
        const panel=node("section");
        panel.id="jcnAdminReviews";

        panel.style.cssText=
            "margin:20px 0;padding:18px;"+
            "border:1px solid #b99a43;border-radius:12px;"+
            "background:#171717;color:#fff;";

        const title=node(
            "h3","Product Review Management"
        );

        title.style.cssText=
            "cursor:pointer;color:#d4af37;"+
            "font-size:18px;font-weight:600;";

        const info=node(
            "p",
            "Moderate inappropriate content without changing original customer ratings."
        );

        const toolbar=node("div");

        toolbar.style.cssText=
            "display:flex;gap:8px;flex-wrap:wrap;"+
            "align-items:center;margin:14px 0;";

        const filter=node("select");

        filter.setAttribute(
            "aria-label","Filter review visibility"
        );

        [
            ["all","All reviews"],
            ["visible","Visible"],
            ["hidden","Hidden"]
        ].forEach(([value,label])=>{
            filter.add(new Option(label,value));
        });

        const status=node("p");
        status.setAttribute("role","status");

        const list=node("div");
        const pagination=node("div");

        pagination.style.cssText=
            "display:flex;align-items:center;"+
            "flex-wrap:wrap;gap:10px;margin-top:12px;";

        let page=1;
        let totalPages=1;
        let generation=0;

        const objectUrls=new Set();

        function clearPhotos(){

            for(const url of objectUrls){
                URL.revokeObjectURL(url);
            }

            objectUrls.clear();
        }

        const previous=button("Previous",()=>{

            if(page>1){
                page--;
                load();
            }
        });

        const next=button("Next",()=>{

            if(page<totalPages){
                page++;
                load();
            }
        });

        const pageLabel=node("span");

        pagination.append(previous,pageLabel,next);

        toolbar.append(
            filter,
            button("Refresh",()=>{
                page=1;
                load();
            })
        );

        async function renderReview(review,revision){

            const card=node("article");

            card.style.cssText=
                "padding:14px 0;border-top:1px solid #444;"+
                "overflow-wrap:anywhere;";

            const rating=Math.max(
                1,Math.min(5,Number(review.rating)||1)
            );

            const product=node(
                "strong",
                review.products?.title||"Purchased product"
            );

            const stars=node(
                "p",
                "\u2605".repeat(rating)+
                "\u2606".repeat(5-rating)
            );

            stars.style.color="#d4af37";

            const visibility=node(
                "p","Visibility: "+review.visibility
            );

            const comment=node(
                "p",review.comment||"No written comment."
            );

            comment.style.whiteSpace="pre-wrap";

            const reason=node("textarea");

            reason.placeholder="Required moderation reason";
            reason.maxLength=500;
            reason.rows=2;

            reason.style.cssText=
                "display:block;width:100%;"+
                "margin:10px 0;padding:8px;";

            const note=node("p");
            note.setAttribute("role","status");

            const gallery=node("div");

            gallery.style.cssText=
                "display:flex;gap:8px;flex-wrap:wrap;";

            const photos=review.jcn_product_review_photos||[];

            if(photos.length){

                const view=button(
                    "View "+photos.length+" photo(s)",
                    async()=>{

                        view.disabled=true;
                        gallery.replaceChildren();

                        try{

                            for(const photo of photos){

                                const blob=await request(
                                    base+"/"+encodeURIComponent(review.id)+
                                    "/photos/"+photo.position,
                                    null,true
                                );

                                if(revision!==generation ||
                                    !card.isConnected){
                                    return;
                                }

                                const url=URL.createObjectURL(blob);

                                objectUrls.add(url);

                                const image=node("img");

                                image.src=url;
                                image.alt="Customer review photo";
                                image.style.cssText=
                                    "max-width:100%;width:180px;"+
                                    "object-fit:contain;border-radius:8px;";

                                gallery.append(image);
                            }

                        }catch(error){

                            note.textContent=error.message;

                        }finally{

                            view.disabled=false;
                        }
                    }
                );

                card.append(view);
            }

            const action=button(
                review.visibility==="visible"
                    ? "Hide Review" : "Restore Review",
                async()=>{

                    const text=reason.value.trim();

                    if(!text || Array.from(text).length>500){

                        note.textContent=
                            "Enter a moderation reason, up to 500 characters.";

                        return;
                    }

                    const destination=
                        review.visibility==="visible"
                            ? "hidden":"visible";

                    if(!window.confirm(
                        "Confirm review visibility change to "+destination+"?"
                    )){
                        return;
                    }

                    action.disabled=true;

                    try{

                        await request(
                            base+"/"+encodeURIComponent(review.id)+
                            "/visibility",{
                                expected:review.visibility,
                                visibility:destination,
                                reason:text
                            }
                        );

                        await load();

                    }catch(error){

                        note.textContent=error.message;

                    }finally{

                        action.disabled=false;
                    }
                }
            );

            const history=node("div");

            const historyButton=button(
                "Moderation History",
                async()=>{

                    historyButton.disabled=true;

                    try{

                        const data=await request(
                            base+"/"+encodeURIComponent(review.id)+
                            "/history"
                        );

                        history.replaceChildren();

                        history.append(
                            node("h4","Latest moderation records")
                        );

                        if(!data.history.length){
                            history.append(node("p","No records yet."));
                        }

                        for(const entry of data.history){

                            history.append(node(
                                "p",
                                date(entry.created_at)+" | "+
                                entry.previous_visibility+" -> "+
                                entry.new_visibility+
                                " | "+entry.reason+
                                " | Admin: "+entry.actor_id
                            ));
                        }

                    }catch(error){

                        note.textContent=error.message;

                    }finally{

                        historyButton.disabled=false;
                    }
                }
            );

            card.prepend(
                product,
                stars,
                node("small",date(review.created_at)),
                comment,
                visibility
            );

            card.append(
                gallery,reason,action,
                historyButton,note,history
            );

            return card;
        }

        async function load(){

            const revision=++generation;

            clearPhotos();
            list.replaceChildren();

            status.textContent="Loading reviews...";
            previous.disabled=true;
            next.disabled=true;

            try{

                const data=await request(
                    base+"?page="+page+
                    "&visibility="+encodeURIComponent(filter.value)
                );

                if(revision!==generation) return;

                totalPages=data.totalPages;

                status.textContent=
                    data.total+" matching review(s).";

                if(!data.reviews.length){

                    list.append(
                        node("p","No reviews to display.")
                    );
                }

                for(const review of data.reviews){

                    const card=await renderReview(
                        review,revision
                    );

                    if(revision!==generation) return;

                    list.append(card);
                }

            }catch(error){

                if(revision===generation){
                    status.textContent=error.message;
                }

            }finally{

                if(revision===generation){

                    pageLabel.textContent=
                        "Page "+page+" of "+totalPages;

                    previous.disabled=page<=1;
                    next.disabled=page>=totalPages;
                }
            }
        }

        filter.addEventListener("change",()=>{

            page=1;
            load();
        });

        window.addEventListener(
            "pagehide",clearPhotos
        );

        panel.append(
            title,info,toolbar,status,list,pagination
        );

        host.append(panel);
        load();
    }

    if(document.readyState==="loading"){

        document.addEventListener(
            "DOMContentLoaded",mount,{once:true}
        );

    }else{

        mount();
    }

})();
