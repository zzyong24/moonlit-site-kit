// Local-only simulator for the demo and unit tests. No path ever falls back to a real fetch.
export function memory(){
  const map=new Map();
  return {getItem:key=>map.get(key)??null,setItem:(key,val)=>map.set(key,String(val)),
    removeItem:key=>map.delete(key),entries:()=>[...map.entries()]};
}
export const demoJpeg=()=>new Blob([new Uint8Array([255,216,255,192,0,17,8,0,18,0,18,3,1,17,0,2,17,0,3,17,0,255,217])],{type:'image/jpeg'});
export function fixture(config,origin='https://'+config.host){
  const db={account:'',credits:0,debt:0,paused:false,aiPaused:false,marker:false,
    ledger:[],rights:{},jobs:new Map(),replay:new Map(),free:{trial:1,paid:1},
    now:Date.now(),hits:{uploads:0,orders:0,spends:0,runs:0,polls:0,outputs:0},
    products:config.products.map(p=>({...p,price_text:'$'+(p.price/100).toFixed(2),
      currency:'usd',providers:['waffo'],buyable:true})), paths:[]};
  const clone=structuredClone;
  const payment=()=>db.ledger[0];
  const settle=(status='paid')=>{
    const row=payment();
    if(!row||row.status!=='pending')return false;
    row.status=status;
    if(status==='paid')db.credits+=row.credits;
    return true
  };
  const gf={
    refresh:async()=>({logged_in:!!db.account,member:{id:db.account,guest:true},credits:db.credits,
      credits_detail:{debt:db.debt},paused:{pay:db.paused,ai:db.aiPaused}}),
    orders:async()=>clone(db.ledger),
    pay:{
      status:async id=>({order:id,status:db.ledger.find(o=>o.id===id)?.status}),
      buy:async(key,provider)=>{
        const p=db.products.find(x=>x.key===key);
        if(provider!=='waffo'||!p?.buyable||db.paused)throw Object.assign(new Error('paused'),{code:'paused'});
        if(!db.account)db.account='guest-'+config.slug;
        const order='o'+String(++db.hits.orders).padStart(20,'0');
        db.ledger.unshift({id:order,provider,kind:'pack',product:key,amount:p.price,currency:p.currency,
          credits:p.credits,status:'pending',created_at:db.now});
        return {order}
      }
    },
    credits:{
      unlocked:async keys=>Object.fromEntries(keys.filter(k=>db.rights[k]).map(k=>[k,clone(db.rights[k])])),
      spend:async(key,amount,note,{expected_account})=>{
        if(!db.account||db.account!==expected_account)throw Object.assign(new Error('changed'),{code:'account_mismatch'});
        if(!db.rights[key]){
          if(amount!==1||db.credits<amount||db.debt)throw new Error('denied');
          db.hits.spends++;db.credits-=amount;
          db.rights[key]={key,amount,note,account_id:db.account}
        }
        return clone(db.rights[key])
      }
    },
    ai:{
      variants:async tool=>{
        const mode=tool.endsWith('-trial')?'trial':'paid';
        return [{key:'reference',available:!db.aiPaused,cost:mode==='trial'?0:1,free_left:db.free[mode]}]
      },
      upload:async image=>{
        if(!image.size)throw new Error('empty');
        const id=String(++db.hits.uploads).padStart(22,'0');return {id,url:'/_ai/in/'+id+'.jpg'}
      }
    }
  };
  const respond=(data,status=200)=>Response.json(data,{status});
  const route=async(path,opts={})=>{
    db.paths.push(path);
    const body=opts.body?JSON.parse(opts.body):null;
    if(path==='/_pay/products')return respond({catalog:{products:db.products},products:db.products,paused:db.paused});
    const game=config.slug+'-usage',tally='/_p/'+game+'/tally';
    if(path===tally+'?scope=all')return respond({game,scope:'all',players:1,fields:db.marker?{used:{mine:'yes'}}:{}});
    if(path===tally&&body?.choice==='yes'){db.marker=true;return respond({game,scope:'all',mine:'yes'})}
    if(path==='/_ai/run'){
      const {tool,k}=body,old=db.replay.get(k),mode=tool.endsWith('-trial')?'trial':'paid';
      if(old)return respond({job:db.jobs.get(old),replayed:true});
      if(!config.ai?.[mode]||tool!==config.slug+'-'+mode)return respond({error:'bad_input'},400);
      if(!db.free[mode])return respond({error:'free_quota_used'},409);
      db.free[mode]--;
      const id='j'+String(++db.hits.runs).padStart(18,'0');
      const job={id,tool,status:db.nextStatus||'succeeded',outputs:[{type:'image',url:'/_a/ai-'+id+'-0.png'}]};
      db.jobs.set(id,job);db.replay.set(k,id);return respond({job})
    }
    if(path.startsWith('/_ai/job/')){
      db.hits.polls++;const job=db.jobs.get(path.split('/').pop());
      return job?respond({job}):respond({error:'not_found'},404)
    }
    if(path.startsWith('/_a/ai-')){
      db.hits.outputs++;
      const bytes=db.output??new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13]);
      return new Response(bytes,{headers:{'content-type':'image/png'}})
    }
    throw new Error('Unexpected fixture path')
  };
  const platform={origin,gf,fixture:true,local:memory(),session:memory(),fetch:route,now:()=>db.now,sleep:async()=>{}};
  return {db,platform,settle,route,gf}
}
