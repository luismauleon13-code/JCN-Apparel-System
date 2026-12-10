
(function(){

    let controller=null;
    let generation=0;

    function node(tag,text,className){

        const element=document.createElement(tag);

        if(text!==undefined){
            element.textContent=String(text);
        }

        if(className){
            element.className=className;
        }

        return element;
    }

    function button(text,handler){

        const element=node(
            "button",text,"jcn-review-button"
        );

        element.type="button";

        element.addEventListener("click",handler);

        return element;
    }

    function stars(rating){

        const count=Math.max(
            0,Math.min(5,Math.round(Number(rating)||0))
        );

        return "\u2605".repeat(count)+
            "\u2606".repeat(5-count);
    }

    function clear(){

        generation++;

        controller?.abort();
        controller=null;

        const host=document.getElementById(
            "jcnPublicReviews"
        );

        if(host){

            host.replaceChildren();
            host.hidden=true;
        }
    }

    function open(product,apiRoot){

        clear();

        const host=document.getElementById(
            "jcnPublicReviews"
        );

        if(!host ||
            !product?.id ||
            !["localhost","127.0.0.1"].includes(
                location.hostname
            )){

            return;
        }

        host.hidden=false;

        const revision=generation;
        let page=1;

        const heading=node("h4","Product Ratings & Reviews");

        const status=node(
            "p","Loading reviews...","jcn-review-status"
        );

        status.setAttribute("role","status");

        const summary=node("div");
        const list=node("div");
        const controls=node(
            "div","","jcn-review-pagination"
        );

        const enlarged=node(
            "div","","jcn-review-enlarged"
        );

        enlarged.hidden=true;

        host.append(
            heading,status,summary,list,controls,enlarged
        );

        function showPhoto(url,alt){

            enlarged.replaceChildren();
            enlarged.hidden=false;

            const close=button("Close photo",()=>{

                enlarged.hidden=true;
                enlarged.replaceChildren();
            });

            const image=node("img");

            image.src=url;
            image.alt=alt;

            enlarged.append(close,image);

            enlarged.scrollIntoView({
                block:"nearest",
                behavior:"auto"
            });

            close.focus({preventScroll:true});
        }

        async function load(){

            controller?.abort();

            const request=new AbortController();

            controller=request;

            status.textContent="Loading reviews...";

            enlarged.hidden=true;
            enlarged.replaceChildren();

            try{

                const response=await fetch(
                    apiRoot+"/api/products/"+
                    encodeURIComponent(product.id)+
                    "/reviews?page="+page,
                    {
                        signal:request.signal,
                        cache:"no-store"
                    }
                );

                const data=await response.json();

                if(revision!==generation ||
                    request.signal.aborted){

                    return;
                }

                if(!response.ok || !data.success){

                    throw Error(
                        data.message ||
                        "Reviews unavailable."
                    );
                }

                summary.replaceChildren();
                list.replaceChildren();
                controls.replaceChildren();

                status.textContent=data.total
                    ? data.total+" verified review(s)"
                    : "No reviews yet.";

                if(!data.total) return;

                const score=node(
                    "div","","jcn-review-score"
                );

                score.append(
                    node(
                        "strong",
                        Number(data.average).toFixed(1)
                    ),
                    node(
                        "span",
                        stars(data.average),
                        "jcn-review-stars"
                    )
                );

                summary.append(score);

                for(let rating=5;rating>=1;rating--){

                    const count=Number(
                        data.distribution?.[rating]||0
                    );

                    const row=node(
                        "div","","jcn-review-distribution"
                    );

                    const progress=node("progress");

                    progress.max=data.total;
                    progress.value=count;

                    progress.setAttribute(
                        "aria-label",
                        rating+" star ratings"
                    );

                    row.append(
                        node("span",rating+" \u2605"),
                        progress,
                        node("span",count)
                    );

                    summary.append(row);
                }

                for(const review of data.reviews||[]){

                    const card=node(
                        "article","","jcn-review-entry"
                    );

                    const date=new Date(review.created_at);

                    const formatted=Number.isNaN(
                        date.getTime()
                    )?"":new Intl.DateTimeFormat(
                        "en-PH",{
                            timeZone:"Asia/Manila",
                            dateStyle:"medium"
                        }
                    ).format(date);

                    card.append(
                        node(
                            "strong",
                            "Verified Buyer",
                            "jcn-review-verified"
                        ),
                        node(
                            "div",
                            stars(review.rating),
                            "jcn-review-stars"
                        ),
                        node(
                            "small",formatted
                        )
                    );

                    if(review.comment){

                        card.append(
                            node("p",review.comment)
                        );
                    }

                    const gallery=node(
                        "div","","jcn-review-gallery"
                    );

                    for(const position of review.photos||[]){

                        const url=
                            apiRoot+"/api/product-reviews/"+
                            encodeURIComponent(review.id)+
                            "/photos/"+
                            encodeURIComponent(position);

                        const photo=node("img");

                        photo.src=url;
                        photo.loading="lazy";
                        photo.alt="Product review photo "+
                            position;

                        const thumb=button("",()=>
                            showPhoto(url,photo.alt)
                        );

                        thumb.classList.add(
                            "jcn-review-thumbnail"
                        );

                        thumb.setAttribute(
                            "aria-label",
                            "Enlarge "+photo.alt
                        );

                        thumb.append(photo);

                        gallery.append(thumb);
                    }

                    card.append(gallery);
                    list.append(card);
                }

                const previous=button("Previous",()=>{

                    if(page>1){
                        page--;
                        load();
                    }
                });

                const next=button("Next",()=>{

                    if(page<data.totalPages){
                        page++;
                        load();
                    }
                });

                previous.disabled=page<=1;

                next.disabled=page>=data.totalPages;

                controls.append(
                    previous,
                    node(
                        "span",
                        "Page "+page+" of "+data.totalPages
                    ),
                    next
                );

            }catch(error){

                if(request.signal.aborted ||
                    revision!==generation){

                    return;
                }

                summary.replaceChildren();
                list.replaceChildren();
                controls.replaceChildren();

                status.textContent=
                    "Reviews could not be loaded.";

                controls.append(
                    button("Retry",load)
                );
            }
        }

        load();
    }

    window.JCNPublicProductReviews={
        open,clear
    };

})();
