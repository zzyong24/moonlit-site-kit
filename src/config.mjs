// Config is data, never a place for credentials. Only compile(config).client reaches a page.
const MODEL = 'gpt-image-2-image-to-image';
function check(ok, field) { if (!ok) throw new Error('请检查配置项 ' + field); }
function keys(obj,names,scope) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>names.includes(k)) && names.every(n=>Object.hasOwn(obj,n)),scope);
}
function number(n,min,max) {return Number.isSafeInteger(n) && n>=min && n<=max}
function label(v,max) {
  return typeof v==='string' && v.trim()===v && v.length>0 && v.length<=max &&
    !/[\u0000-\u001f<>]|https?:\/\/|Bearer\s|(?:sk-|gfs_|KIE_API_KEY|-----BEGIN )/i.test(v);
}
export function validSlug(slug){
  return typeof slug==='string'&&/^[a-z][a-z0-9-]{1,18}[a-z0-9]$/.test(slug)
}
export function validate(source) {
  const c=structuredClone(source);
  keys(c,['slug','host','siteId','products','note','ai'],'fields');
  check(validSlug(c.slug),'slug');
  check(typeof c.host==='string' && c.host.length<190 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(c.host),'host');
  check(typeof c.siteId==='string' && /^s_[a-z0-9]{6,28}$/.test(c.siteId),'siteId');
  check(label(c.note,80),'note');
  check(Array.isArray(c.products) && number(c.products.length,1,60),'products');
  const ids=new Set();
  for(const p of c.products){
    keys(p,['key','name','price','credits'],'products.fields');
    check(typeof p.key==='string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(p.key) && !ids.has(p.key),'products.key');
    check(label(p.name,80) && number(p.price,50,1000000) && number(p.credits,1,10000000),'products.values');
    ids.add(p.key);
  }
  if (c.ai===null) return c;
  const a=c.ai;
  keys(a,['prompt','framing','trial','paid','budget'],'ai');
  check(label(a.prompt,1500) && a.prompt.split('{{framing}}').length===2 &&
    !/[{}]/.test(a.prompt.replace('{{framing}}','')),'ai.prompt');
  check(Array.isArray(a.framing) && number(a.framing.length,1,10) &&
    a.framing.every(x=>label(x,80)&&!/[{}]/.test(x)) && new Set(a.framing).size===a.framing.length,'ai.framing');
  keys(a.budget,['daily','total'],'ai.budget');
  check(number(a.budget.daily,1,100000) && number(a.budget.total,a.budget.daily,1000000),'ai.budget values');
  check(a.trial||a.paid,'ai.routes');
  for(const kind of ['trial','paid']){
    const r=a[kind]; if(r===null)continue;
    keys(r,kind==='paid'?['daily','network']:['daily','network','total'],'ai.'+kind);
    check(number(r.daily,1,a.budget.daily) && number(r.network,1,r.daily),'ai.'+kind+'.limits');
    if(kind==='trial')check(number(r.total,r.daily,a.budget.total),'ai.trial.total');
  }
  return c;
}
export function compile(input){
  const c=validate(input),a=c.ai,slug=c.slug;
  const settings={accounts:true,payments:['waffo'],products:c.products.map(p=>({...p,currency:'usd',guest:true})),
    credits:{signup_bonus:0,daily_bonus:0,checkin_bonus:0,spend_max:1}};
  const client={slug,host:c.host,note:c.note,offers:c.products.map(({key,credits})=>({key,credits})),ai:null};
  const install={settings};
  if(!a)return {client,install,server:null};
  const route=slug+'-image',cred=slug+'-relay';
  const ai=client.ai={framing:a.framing,trial:null,paid:null,game:null};
  if(a.trial){
    ai.game=slug+'-usage';
    install.game={game:ai.game,title:slug+' AI preview',tally:{max_choices:2}};
    install.adminOnly={ai_upload_guest:true};
  }
  settings.ai_upload_limits={member_hour:3,member_day:6,paid_hour:20,paid_day:50,network_day:100,site_day:120};
  install.credential={id:cred,type:'custom',name:slug+' image relay'};
  install.route={name:route,order:'weight',links:[{cred,model:MODEL,endpoint:'image-to-image',weight:1}]};
  install.tools=[];
  const server={slug,siteId:c.siteId,host:c.host,model:MODEL,limits:{...a.budget,trial:a.trial,paid:a.paid},
    prompts:a.framing.map(f=>a.prompt.replace('{{framing}}',()=>f))};
  for(const mode of ['trial','paid']){
    const rule=a[mode];if(!rule)continue;
    const tool=ai[mode]=slug+'-'+mode;
    // Only the server resolves @free. Do not replace it with a client-supplied flag.
    const cfg={kind:'generation',route,fields:{
      photo:{type:'images',required:true,max:1,as:'input_urls'},
      framing:{type:'select',required:true,options:a.framing}},
      prompt_template:a.prompt,fixed:{aspect_ratio:'auto',resolution:'1K',allowance:'{{@free}}',lane:mode},
      prompt_sift:true,variants:{reference:{}},free_per_network:rule.network,free_site_cap:rule.daily,
      ...(mode==='trial'?{cost:0,free_per_day:1}:{cost:1,free_per_day:0,free_per_day_paid:1})};
    install.tools.push({tool,ai:cfg});
  }
  return {client,install,server};
}

// For existing sites, return conflicts instead of replacing entire nested objects.
export function planSettings(existing, patch) {
  const changes={}, conflicts=[];
  const canonical=x=> JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  for(const [k,v] of Object.entries(patch)){
    if(!Object.hasOwn(existing,k))changes[k]=v;
    else if(canonical(existing[k])!==canonical(v))conflicts.push(k);
  }
  return {changes:conflicts.length?{}:changes,conflicts};
}
