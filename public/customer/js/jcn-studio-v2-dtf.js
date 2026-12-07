// JCN Apparel DTF pricelist supplied for D5.36T3. Prices are print-only PHP cents.
(() => {
  const version = 'jcn-dtf-d536t3-v1';
  const formats = Object.freeze([
    ['pocket-3','Pocket Size',3,3,5000,'Front / Back'],
    ['pocket-3-5','Pocket Size',3.5,3.5,5500,'Front / Back'],
    ['across-chest','Across Chest',4,12,8000,'Front chest'],
    ['smaller-than-a4','Smaller than A4',8.2,6,9000,'Front / Back'],
    ['a4','A4',8.2,11.6,10000,'Front / Back'],
    ['side-print','Side Print',4,15,11000,'Side panel'],
    ['a3','A3',11.6,16.5,15000,'Front / Back'],
    ['a2','A2',16,20,18000,'Front / Back']
  ].map(([id,name,widthIn,heightIn,unitCents,location])=>Object.freeze({id,name,widthIn,heightIn,unitCents,location})));
  const find = id => formats.find(format=>format.id===id);
  // Only front/back authored surfaces are supported by this Studio.
  const eligible = (format,side) => Boolean(format && (side==='front'||side==='back') &&
    format.id!=='side-print' && (format.id!=='across-chest'||side==='front'));
  const chart = Object.freeze({left:0,top:0,right:100,bottom:100});
  const epsilon = 1e-8;
  const fits = (box,area=chart) => box.left>=area.left-epsilon && box.top>=area.top-epsilon &&
    box.right<=area.right+epsilon && box.bottom<=area.bottom+epsilon;

  function selection(value,{historical=false}={}) {
    if(value===undefined)return {version,front:null,back:null};
    if(!value || Object.keys(value).length!==3 || !['version','front','back'].every(key=>Object.hasOwn(value,key)) ||
      ['front','back'].some(side=>value[side]!==null && !eligible(find(value[side]),side))) {
      throw Object.assign(new Error('Choose a supported DTF print type for each selected side.'),{status:400});
    }
    if(value.version!==version && !(historical && typeof value.version==='string' && /^jcn-dtf-[a-z0-9-]{1,60}$/.test(value.version))) {
      throw Object.assign(new Error('The DTF rate version changed. Reselect the print type.'),{status:409});
    }
    return {version:value.version,front:value.front,back:value.back};
  }

  function draftGuide(format) {
    if(!format)return null;
    // Relative formats on a common draft canvas. These are not garment measurements.
    const scale = 92 / Math.max(...formats.map(item=>Math.max(item.widthIn,item.heightIn)));
    return {left:50-format.widthIn*scale/2,top:50-format.heightIn*scale/2,
      right:50+format.widthIn*scale/2,bottom:50+format.heightIn*scale/2,verified:false};
  }

  const dtf = Object.freeze({version,formats,find,eligible,selection,chart,fits,draftGuide});
  if(typeof module==='object' && module.exports)module.exports=dtf;
  else window.JCNStudioDTF=dtf;
})();
