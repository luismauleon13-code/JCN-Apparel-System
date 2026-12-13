
(function(){

    const portal=document.currentScript?.dataset.jcnPortal
        || "inventory";

    const apiRoot=
        ["localhost","127.0.0.1"].includes(location.hostname)
        && location.port==="5500"
        ? (window.location.origin + "")
        : "";

    
            async function mount() {

                /* ==================================================
                ADMIN OPERATIONS SESSION VERIFICATION
                ================================================== */

                if (
                    document.documentElement?.hasAttribute?.(
                        "data-jcn-admin-operations"
                    ) &&
                    !(await window.JCNAdminOperations?.ready)
                ) {
                    return;
                }

                if (document.getElementById("jcnVariantHistory")) {
                    return;
                }


        const adminHost=portal==="admin" ? document.getElementById("jcnAdminModuleHost") : null;
        if(portal==="admin" && (!adminHost || document.documentElement.dataset.jcnAdminView!=="stock-history")) return;
        const panel=document.createElement(adminHost ? "section" : "details");
        panel.id="jcnVariantHistory";

        panel.style.cssText=
            "margin:20px 0;padding:18px;border:1px solid #b99a43;"+
            "border-radius:12px;background:#151515;color:#fff;";

        const summary=document.createElement(adminHost ? "h3" : "summary");

        summary.textContent="Variant Stock History";

        summary.style.cssText=
            "cursor:pointer;color:#d4af37;font-size:18px;"+
            "font-weight:600;";

        const intro=document.createElement("p");

        intro.textContent=
            "Exact size and color movements. "+
            "Separate from legacy per-size stock history.";

        intro.style.marginTop="12px";

        const status=document.createElement("p");
        status.setAttribute("role","status");

        const wrapper=document.createElement("div");
        wrapper.style.overflowX="auto";

        const table=document.createElement("table");

        table.style.cssText=
            "width:100%;border-collapse:collapse;"+
            "font-size:13px;color:inherit;";

        const head=table.createTHead();
        const headers=head.insertRow();

        [
            "Date / Time",
            "Product",
            "Size",
            "Color",
            "Before",
            "After",
            "Change",
            "Reason",
            "Actor",
            "Transaction"
        ].forEach(label=>{

            const th=document.createElement("th");

            th.textContent=label;

            th.style.cssText=
                "padding:10px;text-align:left;"+
                "color:#d4af37;white-space:nowrap;";

            headers.append(th);
        });

        const tbody=table.createTBody();

        wrapper.append(table);

        const controls=document.createElement("div");

        controls.style.cssText=
            "display:flex;gap:10px;align-items:center;"+
            "flex-wrap:wrap;margin-top:14px;";

        function button(label){

            const btn=document.createElement("button");

            btn.type="button";
            btn.textContent=label;

            btn.style.cssText=
                "padding:8px 14px;background:#242424;"+
                "color:#d4af37;border:1px solid #b99a43;"+
                "border-radius:7px;";

            return btn;
        }

        const previous=button("Previous");
        const next=button("Next");
        const refresh=button("Refresh");

        const pageLabel=document.createElement("span");

        controls.append(
            previous,pageLabel,next,refresh
        );

        panel.append(
            summary,intro,status,wrapper,controls
        );

        let page=1;
        let totalPages=1;
        let loading=false;

        const formatDate=new Intl.DateTimeFormat(
            "en-PH",
            {
                timeZone:"Asia/Manila",
                dateStyle:"medium",
                timeStyle:"short"
            }
        );

        function updateControls(){

            previous.disabled=loading || page<=1;

            next.disabled=loading || page>=totalPages;

            refresh.disabled=loading;

            pageLabel.textContent=
                "Page "+page+" of "+totalPages;
        }

        async function load(){

            if(loading) return;

            const token=localStorage.getItem(
                portal==="admin"
                    ? "adminToken"
                    : "staffToken"
            );

            tbody.replaceChildren();

            if(!token){

                status.textContent=
                    "Sign in to view variant stock history.";

                return;
            }

            loading=true;
            updateControls();

            status.textContent="Loading stock history...";

            try{

                const response=await fetch(
                    apiRoot+
                    "/api/inventory/variant-history"+
                    "?page="+page+"&limit=50",
                    {
                        headers:{
                            Authorization:"Bearer "+token
                        },
                        cache:"no-store"
                    }
                );

                const data=await response.json();

                if(!response.ok || !data.success ||
                    !Array.isArray(data.history)){

                    throw new Error(
                        data.message ||
                        "Unable to load variant history."
                    );
                }

                totalPages=Math.max(
                    1,Number(data.totalPages)||1
                );

                for(const entry of data.history){

                    const tr=tbody.insertRow();

                    const date=new Date(entry.created_at);

                    const change=Number(
                        entry.quantity_change
                    );

                    const values=[
                        Number.isNaN(date.getTime())
                            ? "Unavailable"
                            : formatDate.format(date),

                        entry.product_title,
                        entry.size,
                        entry.color,
                        entry.quantity_before,
                        entry.quantity_after,

                        (change>0?"+":"")+change,

                        entry.reason,
                        entry.actor,
                        entry.transaction_ref
                    ];

                    values.forEach((value,index)=>{

                        const td=tr.insertCell();

                        td.textContent=String(value??"-");

                        td.style.cssText=
                            "padding:10px;"+
                            "border-top:1px solid #383838;"+
                            "overflow-wrap:anywhere;";

                        if(index===6){

                            td.style.color=change>0
                                ? "#65d6a0"
                                : "#ff8585";

                            td.style.fontWeight="600";
                        }
                    });
                }

                status.textContent=data.history.length
                    ? data.total+" recorded movements."
                    : "No variant stock movements recorded.";

            }catch(error){

                status.textContent=error.message;
                totalPages=1;

            }finally{

                loading=false;
                updateControls();
            }
        }

        previous.addEventListener("click",()=>{

            if(!loading && page>1){
                page--;
                load();
            }
        });

        next.addEventListener("click",()=>{

            if(!loading && page<totalPages){
                page++;
                load();
            }
        });

        refresh.addEventListener("click",()=>{

            page=1;
            load();
        });

        panel.addEventListener("toggle",()=>{

            if(panel.open){
                load();
            }
        });

        const host=
            adminHost || document.querySelector("main") ||
            document.querySelector(".container-fluid") ||
            document.querySelector(".container.shell") ||
            document.body;

        host.prepend(panel);

        updateControls();
        if(adminHost) load();
    }

    if(document.readyState==="loading"){

        document.addEventListener(
            "DOMContentLoaded",mount,{once:true}
        );

    }else{
        mount();
    }

})();
