// A focusable explanation target for native disabled buttons. Business actions stay disabled.
(() => {
  const ids=['jcnV2Add','jcnV2Check','nextToDesign','applyBodyFit','saveDraftButton','reviewButton','jcnDtfResize'];
  const tip=document.createElement('div');
  tip.id='jcnStudioActionTip';tip.className='jcn-action-tip';tip.setAttribute('role','tooltip');tip.hidden=true;
  document.body.append(tip);
  let current=null;
  function hide(){tip.hidden=true;current=null;}
  function show(wrapper,button){
    if(!button.disabled || button.hidden || !button.dataset.disabledReason)return;
    (button.closest('dialog') || document.body).append(tip);
    tip.textContent=button.dataset.disabledReason;tip.hidden=false;current=wrapper;
    const rect=wrapper.getBoundingClientRect(), size=tip.getBoundingClientRect();
    tip.style.left=Math.max(8,Math.min(innerWidth-size.width-8,rect.left))+'px';
    tip.style.top=Math.max(8,Math.min(innerHeight-size.height-8,
      rect.bottom+size.height+8<innerHeight?rect.bottom+6:rect.top-size.height-6))+'px';
  }
  for(const id of ids){
    const button=document.getElementById(id);
    if(!button)continue;
    const wrapper=document.createElement('span');wrapper.className='jcn-action-help';
    button.before(wrapper);wrapper.append(button);
    const explanation=document.createElement('span');
    explanation.id=id+'Reason';explanation.hidden=true;wrapper.append(explanation);
    function sync(){
      wrapper.hidden=button.hidden;
      wrapper.dataset.disabled=String(button.disabled);
      wrapper.tabIndex=button.disabled && !button.hidden?0:-1;
      if(button.disabled){
        wrapper.setAttribute('role','group');wrapper.setAttribute('aria-disabled','true');
        wrapper.setAttribute('aria-label',button.textContent);
        explanation.textContent=button.dataset.disabledReason || 'Unavailable';
        wrapper.setAttribute('aria-describedby',explanation.id);
      }else for(const attribute of ['role','aria-disabled','aria-label','aria-describedby','aria-description'])wrapper.removeAttribute(attribute);
      if(current===wrapper){
        if(button.disabled && !button.hidden && button.dataset.disabledReason)show(wrapper,button);
        else hide();
      }
    }
    wrapper.addEventListener('pointerenter',()=>show(wrapper,button));
    wrapper.addEventListener('pointerleave',()=>{
      if(current===wrapper && document.activeElement!==wrapper)hide();
    });
    wrapper.addEventListener('focus',()=>show(wrapper,button));
    wrapper.addEventListener('blur',()=>{if(current===wrapper)hide();});
    wrapper.addEventListener('click',event=>{if(button.disabled){event.preventDefault();show(wrapper,button);}});
    wrapper.addEventListener('keydown',event=>{
      if(button.disabled && ['Enter',' '].includes(event.key)){event.preventDefault();show(wrapper,button);}
    });
    new MutationObserver(sync).observe(button,{attributes:true,attributeFilter:['disabled','hidden','data-disabled-reason']});
    sync();
  }
  function syncSave(){
    const button=document.getElementById('saveDraftButton');
    button.disabled=!window.JCNStudio3DBridge.selection();
    button.dataset.disabledReason='Choose a garment before saving.';
  }
  window.addEventListener('jcn:studio3d-selection',syncSave);syncSave();
  document.addEventListener('keydown',event=>{if(event.key==='Escape')hide();});
  document.addEventListener('scroll',()=>{
    // Keyboard focus can scroll a disabled action into view after its focus event.
    if(current && document.activeElement===current){
      const rect=current.getBoundingClientRect();
      const button=current.querySelector('button:disabled');
      if(button && rect.bottom>0 && rect.top<innerHeight){
        show(current,button);
        return;
      }
    }
    hide();
  },true);
  window.addEventListener('resize',hide);
  document.addEventListener('pointerdown',event=>{if(current && !current.contains(event.target))hide();});
})();


// ======================================================
// JCN CUSTOMER CUSTOMIZATION TUTORIAL
// ======================================================

(() => {
  const header = document.querySelector(".header-actions");
  const draftButton = document.getElementById("draftButton");

  if (!header || !draftButton) return;

  const steps = [
    {
      icon: "01",
      title: "Choose your garment",
      description: "Select your preferred apparel, size, color and quantity.",
      tasks: [
        "Select your garment",
        "Choose size and color",
        "Set quantity",
        "Confirm your selection"
      ],
      tip: "Use Find My Size for a size recommendation."
    },
    {
      icon: "02",
      title: "Create your design",
      description: "Personalize your garment using the available design tools.",
      tasks: [
        "Add text, artwork or shapes",
        "Choose element colors",
        "Adjust size, rotation and position",
        "Check the front and back preview"
      ],
      tip: "Use the 2D editor to position artwork and the 3D preview to inspect your design."
    },
    {
      icon: "03",
      title: "Choose a DTF print type",
      description: "Select a suitable print format for each side containing artwork.",
      tasks: [
        "Choose the front print format",
        "Choose the back print format if needed",
        "Check the print boundaries"
      ],
      tip: "Your selected DTF print format affects your estimated price."
    },
    {
      icon: "04",
      title: "Review your creation",
      description: "Review your customized garment before submitting it.",
      tasks: [
        "Inspect the artwork preview",
        "Verify sizes, colors and quantities",
        "Check the estimated price"
      ],
      tip: "Make sure all design details are correct before submission."
    },
    {
      icon: "05",
      title: "Submit for designer approval",
      description: "Send your customized garment to our Graphic Designer.",
      tasks: [
        "Select Send to Graphic Designer",
        "Check your review status",
        "Wait for approval or requested revisions"
      ],
      tip: "You may be asked to revise your artwork before approval."
    },
    {
      icon: "06",
      title: "Proceed to checkout",
      description: "Once approved, your customized garment can be added to your cart.",
      tasks: [
        "Confirm your approved design",
        "Add the design to your cart",
        "Review payment and delivery details",
        "Complete checkout"
      ],
      tip: "Check your final quotation before placing the order."
    }
  ];

  let currentStep = 0;

  const style = document.createElement("style");

  style.textContent = [
    "#jcnTutorialButton{white-space:nowrap;cursor:pointer}",
    "#jcnTutorialDrawer[hidden]{display:none!important}",
    "#jcnTutorialDrawer{position:fixed;top:12px;right:12px;bottom:12px;width:min(390px,calc(100vw - 24px));z-index:10000;background:#171717;color:#f4f4f4;border:1px solid #96763a;border-radius:16px;box-shadow:0 16px 60px #0008;display:flex;flex-direction:column;padding:20px;overflow:auto;font-family:inherit;box-sizing:border-box}",
    "#jcnTutorialDrawer *{box-sizing:border-box}",
    "#jcnTutorialDrawer button{font:inherit;cursor:pointer}",
    "#jcnTutorialDrawer button:disabled{opacity:.4;cursor:not-allowed}",
    "#jcnTutorialDrawer .tutorial-header{display:flex;align-items:center;justify-content:space-between;gap:10px}",
    "#jcnTutorialDrawer h2{color:#eac35c;font-size:20px;margin:0}",
    "#jcnTutorialDrawer h3{font-size:23px;margin:12px 0}",
    "#jcnTutorialDrawer p{font-size:13px;line-height:1.65;color:#ccc}",
    "#jcnTutorialDrawer .tutorial-close{background:transparent;border:1px solid #665333;color:#eac35c;border-radius:8px;width:34px;height:34px}",
    "#jcnTutorialDrawer .tutorial-progress{height:6px;background:#39352c;border-radius:8px;overflow:hidden;margin:10px 0 18px}",
    "#jcnTutorialProgressFill{height:100%;background:#eac35c;transition:width .2s ease}",
    "#jcnTutorialDrawer .tutorial-card{background:#22211e;border:1px solid #40392c;border-radius:12px;padding:17px}",
    "#jcnTutorialDrawer .tutorial-icon{display:flex;align-items:center;justify-content:center;width:46px;height:46px;background:#3b3020;border-radius:10px;color:#eac35c;font-size:20px;font-weight:bold}",
    "#jcnTutorialDrawer .tutorial-task{display:flex;align-items:start;gap:9px;padding:7px 0;font-size:13px}",
    "#jcnTutorialDrawer .tutorial-task span{color:#eac35c}",
    "#jcnTutorialDrawer .tutorial-tip{border-top:1px solid #494034;margin-top:15px;padding-top:12px}",
    "#jcnTutorialDrawer .tutorial-tip strong{color:#eac35c;font-size:12px}",
    "#jcnTutorialDrawer .tutorial-nav{display:flex;gap:10px;margin-top:18px}",
    "#jcnTutorialDrawer .tutorial-nav button{flex:1;padding:11px 7px;border-radius:8px;font-weight:bold;font-size:12px}",
    "#jcnTutorialPrevious{background:transparent;border:1px solid #665333;color:#eac35c}",
    "#jcnTutorialNext{background:#eac35c;border:1px solid #eac35c;color:#111}",
    "#jcnTutorialSkip{background:transparent;border:0;color:#aaa;padding:12px;font-size:12px;margin-top:6px}",
    "#jcnTutorialDots{display:flex;justify-content:center;gap:8px;margin-top:16px}",
    "#jcnTutorialDots button{width:9px;height:9px;padding:0;border:0;border-radius:50%;background:#555}",
    "@media(max-width:720px){#jcnTutorialDrawer{top:auto;bottom:8px;right:8px;width:calc(100vw - 16px);max-height:85dvh;padding:16px}#jcnTutorialButton{font-size:11px;padding:7px}}"
  ].join("\n");

  document.head.append(style);

  const button = document.createElement("button");
  button.id = "jcnTutorialButton";
  button.type = "button";
  button.className = "outline-button";
  button.textContent = "How to Customize";
  button.setAttribute("aria-controls", "jcnTutorialDrawer");
  button.setAttribute("aria-expanded", "false");

  header.insertBefore(button, draftButton);

  const drawer = document.createElement("aside");
  drawer.id = "jcnTutorialDrawer";
  drawer.hidden = true;
  drawer.setAttribute("aria-label", "Customization tutorial");

  drawer.innerHTML = [
    '<div class="tutorial-header">',
      '<h2>Customization Guide</h2>',
      '<button type="button" class="tutorial-close" id="jcnTutorialClose" aria-label="Close tutorial">&times;</button>',
    '</div>',
    '<p>Everything you need to get started.</p>',
    '<p id="jcnTutorialCounter"></p>',
    '<div class="tutorial-progress">',
      '<div id="jcnTutorialProgressFill"></div>',
    '</div>',
    '<div class="tutorial-card" aria-live="polite">',
      '<div class="tutorial-icon" id="jcnTutorialIcon"></div>',
      '<h3 id="jcnTutorialTitle"></h3>',
      '<p id="jcnTutorialDescription"></p>',
      '<div id="jcnTutorialTasks"></div>',
      '<div class="tutorial-tip">',
        '<strong>Helpful tip</strong>',
        '<p id="jcnTutorialTip"></p>',
      '</div>',
    '</div>',
    '<div id="jcnTutorialDots"></div>',
    '<div class="tutorial-nav">',
      '<button type="button" id="jcnTutorialPrevious">Previous</button>',
      '<button type="button" id="jcnTutorialNext">Next Step</button>',
    '</div>',
    '<button type="button" id="jcnTutorialSkip">Skip tutorial</button>'
  ].join("");

  document.body.append(drawer);

  const get = id => document.getElementById(id);

  function renderTutorial() {
    const step = steps[currentStep];

    get("jcnTutorialCounter").textContent =
      "Step " + (currentStep + 1) + " of " + steps.length;

    get("jcnTutorialProgressFill").style.width =
      ((currentStep + 1) / steps.length * 100) + "%";

    get("jcnTutorialIcon").textContent = step.icon;
    get("jcnTutorialTitle").textContent = step.title;
    get("jcnTutorialDescription").textContent = step.description;
    get("jcnTutorialTip").textContent = step.tip;

    const tasks = get("jcnTutorialTasks");
    tasks.replaceChildren();

    for (const task of step.tasks) {
      const row = document.createElement("div");
      row.className = "tutorial-task";

      const check = document.createElement("span");
      check.textContent = "\u2713";

      const label = document.createElement("div");
      label.textContent = task;

      row.append(check, label);
      tasks.append(row);
    }

    const dots = get("jcnTutorialDots");
    dots.replaceChildren();

    steps.forEach((item, index) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.setAttribute("aria-label", "Tutorial step " + (index + 1));
      dot.setAttribute("aria-pressed", String(index === currentStep));
      dot.style.background =
        index === currentStep ? "#eac35c" : "#555";

      dot.onclick = () => {
        currentStep = index;
        renderTutorial();
      };

      dots.append(dot);
    });

    get("jcnTutorialPrevious").disabled = currentStep === 0;

    get("jcnTutorialNext").textContent =
      currentStep === steps.length - 1
        ? "Start Customizing"
        : "Next Step";
  }

  function setOpen(open) {
    drawer.hidden = !open;

    button.setAttribute(
      "aria-expanded",
      String(open)
    );

    if (open) {
      renderTutorial();
      get("jcnTutorialClose").focus();
    } else {
      button.focus();
    }
  }

  button.onclick = () => setOpen(drawer.hidden);

  get("jcnTutorialClose").onclick = () => setOpen(false);
  get("jcnTutorialSkip").onclick = () => setOpen(false);

  get("jcnTutorialPrevious").onclick = () => {
    if (currentStep > 0) {
      currentStep--;
      renderTutorial();
    }
  };

  get("jcnTutorialNext").onclick = () => {
    if (currentStep < steps.length - 1) {
      currentStep++;
      renderTutorial();
    } else {
      setOpen(false);
    }
  };

  drawer.addEventListener("keydown", event => {
    if (event.key === "Escape" && !drawer.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  });

  renderTutorial();
})();
