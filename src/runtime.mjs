// The browser bundle calls these factories with no test doubles.
export function createRuntime(spec, platform={}) {
  const fail=(code)=>{throw Object.assign(new Error(code),{code})};
  const cfg=structuredClone(spec);
  const base=platform.origin ?? globalThis.location?.origin;
  const fixture=platform.fixture===true && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(base);
  if(!cfg?.slug||!cfg.host||!cfg.offers?.length)fail('invalid_site');
  const prefix='gfkit:'+cfg.host+':'+cfg.slug+':1:';
  const now=platform.now??Date.now;
  const guard=()=>{
    if(!fixture && (base!=='https://'+cfg.host||globalThis.GF_PREVIEW||globalThis.GF_PREVIEW_CATALOG||
        globalThis.location?.pathname?.startsWith('/_preview/')))fail('wrong_site_or_preview');
  };
  function api(){
    guard();
    const gf=platform.gf??globalThis.GF;
    if(!gf?.refresh)fail('missing_sdk');
    return gf
  }
  function storage(k,local=false){
    function get(){
      const s=local?(platform.local??globalThis.localStorage):(platform.session??globalThis.sessionStorage);
      if(!s)fail('storage_unavailable');
      return s
    }
    const key=prefix+k;
    return Object.freeze({
      read(){
        try{
          const raw=get().getItem(key);
          return raw===null?null:JSON.parse(raw);
        }catch{fail('storage_unavailable')}
      },
      write(value){
        try{
          const s=get(),text=value===null?null:JSON.stringify(value);
          if(text===null)s.removeItem(key);else s.setItem(key,text);
          if(s.getItem(key)!==text)fail('storage_unavailable');
        }catch{fail('storage_unavailable')}
      }
    });
  }
  async function request(path,body,timeout=18000) {
    guard();
    if(!/^\/[^/\\]/.test(path)||new URL(path,base).origin!==base)fail('bad_path');
    const fetcher=platform.fetch??globalThis.fetch;
    return fetcher(path,{credentials:'same-origin',cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(timeout),...(body!==undefined?{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  }
  async function json(path,body,timeout) {
    let res,v;
    try{res=await request(path,body,timeout);v=await res.json()}catch(e){
      if(e?.code==='wrong_site_or_preview')throw e;
      fail('network')
    }
    if(!res.ok){
      const code=v?.error?.code??v?.error;
      fail(typeof code==='string'&&/^[a-z0-9_]{1,52}$/.test(code)?code:'http_error')
    }
    if(!v||typeof v!=='object')fail('invalid_reply');
    return v;
  }
  const busy=new Set();
  async function lock(kind,run){
    if(busy.has(kind))fail('busy');
    busy.add(kind);
    try{
      const locks=platform.locks??globalThis.navigator?.locks;
      return await (locks?.request?locks.request(prefix+kind,{ifAvailable:true},held=>held?run():fail('busy')):run());
    }finally{busy.delete(kind)}
  }
  const blobKeys=new WeakMap();
  async function hash(input){
    if(input instanceof Blob&&blobKeys.has(input))return blobKeys.get(input);
    const data=typeof input==='string'?new TextEncoder().encode(input):input instanceof Blob?await input.arrayBuffer():input;
    if(!data?.byteLength||!globalThis.crypto?.subtle)fail('invalid_source');
    const bytes=await crypto.subtle.digest('SHA-256',data);
    const encoded=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    if(input instanceof Blob)blobKeys.set(input,encoded);
    return encoded;
  }
  const assetPrefix=cfg.slug+'.1.';
  const keyFor=async input=>assetPrefix+await hash(input);
  function validKey(key){
    if(typeof key!=='string'||!key.startsWith(assetPrefix)||!/^[a-f0-9]{64}$/.test(key.slice(assetPrefix.length)))fail('invalid_asset');
  }
  const sleep=platform.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
  return Object.freeze({cfg,base,now,guard,api,storage,request,json,fail,lock,hash,keyFor,validKey,sleep});
}
