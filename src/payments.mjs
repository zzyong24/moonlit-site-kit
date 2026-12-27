// Prices come from GeFeiSites. The server is authoritative for orders and entitlements.
export function createPayments(rt) {
  const {cfg,now,api,fail,validKey,lock,storage,json}=rt;
  const receipt=storage('order',true);
  const same=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
  const date=o=>{const n=Number(o.created_at);return n>0?(n>1e12?n:n*1000):Date.parse(o.created_at)||0};
  const sku=key=>cfg.offers.find(o=>o.key===key);
  const isMoney=v=>Number.isSafeInteger(v)&&v>=50&&v<=1000000;
  const stampOK=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
  const hasOrder=v=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,100}$/.test(v);
  async function catalog(){
    const raw=await json('/_pay/products');
    const products=raw.catalog?.products??raw.products;
    if(!Array.isArray(products))fail('catalog_unavailable');
    return cfg.offers.map(want=>{
      const found=products.filter(x=>x?.key===want.key);
      if(!found.length)return null;
      const p=found[0];
      if(found.length!==1||p.currency!=='usd'||p.credits!==want.credits||!isMoney(p.price)||
         typeof p.price_text!=='string'||!p.price_text||p.first_bonus>0)fail('catalog_mismatch');
      return Object.freeze({key:p.key,name:p.name||p.key,price:p.price,priceText:p.price_text,
        credits:want.credits,currency:p.currency,buyable:p.buyable===true&&!raw.paused&&Array.isArray(raw.products)&&
          raw.products.some(row=>row.key===p.key&&row.price===p.price&&row.currency===p.currency&&
            row.credits===p.credits&&row.providers?.includes('waffo'))});
    }).filter(Boolean)
  }
  async function account(){
    const raw=await api().refresh();
    if(!raw||raw.off||typeof raw.logged_in!=='boolean')fail('account_unavailable');
    const id=raw.logged_in?String(raw.member?.id||''):'';
    if(raw.logged_in&&!id)fail('account_unavailable');
    const amount=raw.credits??0,debt=raw.credits_detail?.debt??0;
    if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(debt))fail('account_unavailable');
    return {id,credits:id?Math.max(0,amount):0,reversed:amount<0||debt>0,
      sale:!raw.paused?.pay,ai:!raw.paused?.ai,guest:!!raw.member?.guest}
  }
  async function sameUser(id){
    const a=await account();
    if(a.id!==id)fail('account_changed');
    return a;
  }
  async function inspect(key){
    validKey(key);
    const a=await account();
    if(!a.id)return {...a,owns:false};
    const rights=await api().credits.unlocked([key]);
    if(!rights||typeof rights!=='object'||Array.isArray(rights))fail('verification_pending');
    const current=await sameUser(a.id);
    return {...current,owns:!current.reversed&&Object.hasOwn(rights,key)&&rights[key]?.amount===1}
  }
  async function orders(id){
    if(!id)return [];
    const list=await api().orders({all:true,limit:100});
    if(!Array.isArray(list)||list.some(x=>!hasOrder(x?.id)))fail('orders_unavailable');
    await sameUser(id);return list;
  }
  function pending(){
    const p=receipt.read();
    if(p===null)return null;
    validKey(p.asset);
    if(p.v!==1||p.slug!==cfg.slug||p.host!==cfg.host||!stampOK(p.selection)||
      typeof p.owner!=='string'||p.currency!=='usd'||!isMoney(p.amount)||
      !sku(p.product)||p.qty!==sku(p.product).credits||(!hasOrder(p.id)&&p.id!=='')||
      !Array.isArray(p.previous)||p.previous.length>100||p.previous.some(id=>!hasOrder(id))||
      !Number.isSafeInteger(p.at)||p.at<1||p.at>now()+60000)fail('bad_receipt');
    return Object.freeze(p)
  }
  const related=o=>o.kind==='pack'&&o.provider==='waffo'&&!!sku(o.product)&&o.currency==='usd';
  const refunded=o=>o.status==='refunded'||Number(o.refunded??0)>0;
  const settled=o=>related(o)&&o.status==='paid'&&!refunded(o)&&o.credits===sku(o.product).credits&&isMoney(o.amount);
  const checks=new Map();
  async function lookup(row,id){
    if(!related(row)||row.status!=='pending'||!date(row)||now()-date(row)<60000||
       now()-(checks.get(row.id)??0)<60000||!api().pay?.status)return false;
    checks.set(row.id,now());
    let result;try{result=await api().pay.status(row.id)}catch{return false}
    await sameUser(id);
    return same(result?.order,row.id)&&['paid','canceled'].includes(result.status);
  }
  function eligible(me){
    if(me.reversed)fail('refund_adjustment');
    if(!me.sale)fail('sales_paused');
    if(me.credits>0)fail('use_balance');
  }
  async function checkout(asset,offer,{confirmed=false,selection,accountId}={}){
    if(confirmed!==true)fail('confirm_checkout');
    validKey(asset);if(!stampOK(selection))fail('invalid_selection');
    return lock('orders',async()=>{
      if(pending())fail('pending_order');
      const me=await inspect(asset);
      if(me.id!==accountId)fail('account_changed');
      if(me.owns)return {state:'ready',owner:me.id};
      eligible(me);
      const next=(await catalog()).find(p=>p.key===offer?.key);
      if(!next?.buyable||!offer?.buyable)fail('not_buyable');
      if(next.price!==offer.price||next.currency!==offer.currency||next.credits!==offer.credits)fail('price_changed');
      let history=await orders(me.id);
      const active=row=>related(row)&&row.status==='pending'&&date(row)>now()-25*60000;
      const prior=history.find(active);
      if(prior){
        if(!await lookup(prior,me.id))fail('pending_order');
        history=await orders(me.id);
        if(history.some(active)||!history.some(x=>x.id===prior.id&&x.status==='canceled'))fail('pending_order')
      }
      const gf=api();
      if(!gf.pay?.buy)fail('missing_sdk');
      eligible(await sameUser(me.id));
      const record={v:1,slug:cfg.slug,host:cfg.host,id:'',asset,owner:me.id,amount:next.price,currency:next.currency,
        product:next.key,qty:next.credits,at:now(),selection,previous:history.map(x=>x.id)};
      // Persist before redirect. A lost response must not start another checkout.
      receipt.write(record);
      try{
        const result=await gf.pay.buy(next.key,'waffo');
        if(!result){receipt.write(null);fail('login_required')}
        const id=result.order?.id??result.order;
        if(hasOrder(id))receipt.write({...record,id});
        return {state:'pending'};
      }catch(e){
        if(['login_required','product_not_found','bad_product','not_supported','currency_not_supported','paused'].includes(e?.code)){
          receipt.write(null);throw e;
        }
        fail('payment_unknown')
      }
    })
  }
  async function readOrder(p,canRefresh=true){
    const me=await inspect(p.asset);
    if(p.owner&&me.id!==p.owner)fail('account_changed');
    if(me.reversed)return {state:'reversed'};
    if(!me.id)return {state:'pending'};
    const history=await orders(me.id);
    const candidates=history.filter(o=>related(o)&&!p.previous.includes(o.id)&&
       o.product===p.product&&o.amount===p.amount&&o.credits===p.qty&&o.currency===p.currency&&
       (p.id?o.id===p.id:date(o)>=p.at-120000&&date(o)<=p.at+30*60000));
    if(!candidates.length)return {state:'pending'};
    if(candidates.length!==1)return {state:'ambiguous'};
    const row=candidates[0];
    if(refunded(row))return {state:'refunded'};
    if(['failed','canceled'].includes(row.status))return {state:'canceled'};
    if(canRefresh&&await lookup(row,me.id))return readOrder(p,false);
    if(!settled(row))return {state:'pending'};
    if(me.owns)return {state:'ready',owner:me.id};
    if(me.credits<1)return {state:'pending'};
    if(!p.id||now()-p.at>86400000)return {state:'review',owner:me.id};
    return {state:'verified',owner:me.id}
  }
  async function spend(asset,owner){
    const me=await inspect(asset);
    if(!me.id||me.id!==owner)fail('account_changed');
    if(me.reversed)fail('refund_adjustment');
    if(me.owns)return {state:'ready',owner};
    if(me.credits<1)fail('no_balance');
    let r;
    try{r=await api().credits.spend(asset,1,cfg.note,{expected_account:owner})}
    catch(e){
      if(e?.code==='account_mismatch')fail('account_changed');
      await assertAccess(asset,owner);
      return {state:'ready',owner};
    }
    if(!r||r.amount!==1||r.key!==asset||(r.account_id!=null&&!same(r.account_id,owner)))fail('bad_receipt');
    await assertAccess(asset,owner);
    return {state:'ready',owner}
  }
  // No automatic spend after a missing order id or a changed selection.
  async function resume(asset,selection){
    validKey(asset);
    return lock('orders',async()=>{
      const p=pending(); if(!p)return {state:'idle'};
      if(asset!==p.asset||selection!==p.selection)return {state:'reselect'};
      let result=await readOrder(p);
      if(result.state==='verified')result=await spend(p.asset,result.owner);
      if(['ready','canceled','refunded','reversed'].includes(result.state))receipt.write(null);
      return result
    })
  }
  async function forgetPending(confirmed=false){
    if(confirmed!==true)fail('confirm_forget');
    return lock('orders',async()=>{receipt.write(null)})
  }
  async function redeem(asset,{accountId,confirmed=false}={}){
    validKey(asset);
    if(confirmed!==true)fail('confirm_redeem');
    return lock('orders',async()=>{
      if(pending())fail('pending_order');
      return spend(asset,accountId);
    })
  }
  async function assertAccess(asset,owner){
    const status=await inspect(asset);
    if(!owner||status.id!==owner)fail('account_changed');
    if(!status.owns||status.reversed)fail('locked');
    return status;
  }
  async function paidAccess(asset,owner){
    await assertAccess(asset,owner);
    if(!(await orders(owner)).some(settled))fail('paid_required');
    return assertAccess(asset,owner);
  }
  async function deliver(asset,owner,build){
    return lock('delivery',async()=>{
      await assertAccess(asset,owner);
      const item=await build();
      await assertAccess(asset,owner);
      return item;
    })
  }
  return Object.freeze({catalog,account,inspect,pending,checkout,resume,forgetPending,redeem,assertAccess,paidAccess,deliver})
}
