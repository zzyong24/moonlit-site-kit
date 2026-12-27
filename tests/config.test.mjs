import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {createHash} from 'node:crypto'
import {validate,compile,planSettings} from '../src/config.mjs'
import {buildFiles} from '../src/bundle.mjs'
import {createKit} from '../src/index.mjs'
import paint from '../examples/paint.json' with {type:'json'}
import pets from '../examples/portraits.json' with {type:'json'}
import tiles from '../examples/tiles.json' with {type:'json'}
import {fixture} from '../demo/fixture.mjs'

test('config validation rejects accidental credential fields, unsafe values and incompatible caps',()=>{
  const mutate=[x=>x.key='placeholder',x=>x.ai.secret='placeholder',x=>x.host='http://bad.example',
    x=>x.products[0].price=3.99,x=>x.products[0].credits=-1,x=>x.products.push(x.products[0]),
    x=>x.ai.prompt='unknown {{data}}',x=>x.note='<style>',x=>x.ai.trial.daily=20,
    x=>x.ai.paid.network=0,x=>x.ai.budget.total=1,x=>x.siteId='bad site',x=>x.ai.framing=['{}']];
  for(const change of mutate){const c=structuredClone(paint);change(c);assert.throws(()=>validate(c),/请检查配置项/)}
})
test('isolated tools, game, named route and credential per site; no fallback route',()=>{
  const first=compile(paint),second=compile(pets);
  for(const key of ['game','trial','paid'])assert.notEqual(first.client.ai[key],second.client.ai[key]);
  assert.notEqual(first.install.route.name,second.install.route.name);
  for(const x of [first,second]){
    assert.equal(x.install.route.links.length,1);
    assert.equal(x.install.route.links[0].cred,x.install.credential.id);
    assert.equal(x.install.credential.type,'custom');
    assert.deepEqual(x.install.settings.payments,['waffo']);
    for(const {ai} of x.install.tools){
      assert.equal(ai.route,x.install.route.name);
      assert.equal(ai.fixed.allowance,'{{@free}}');
      assert.equal(ai.prompt_sift,true)
    }
  }
})
test('AI can be disabled, paid only, or trial only without emitting unused tools',async()=>{
  assert.equal(compile(tiles).client.ai,null);
  const files=await buildFiles(tiles);
  assert.ok(!files['worker.mjs']);assert.ok(!files['wrangler.example.jsonc']);
  assert.doesNotMatch(files['browser.js'],/\/_ai\/run|\/_ai\/in/);
  for(const mode of ['paid','trial']){
    const c=structuredClone(paint);c.ai[mode]=null;
    const x=compile(c);
    assert.equal(x.install.tools.length,1);assert.equal(x.client.ai[mode],null);
    assert.ok(!Object.hasOwn(x.install.settings,'ai_upload_guest'));
    assert.equal(!!x.install.adminOnly?.ai_upload_guest,mode!=='trial')
  }
})
test('existing catalogs are never merged or overwritten implicitly',async()=>{
  const {install}=compile(paint);
  const old={products:[{name:'prior catalog'}],ownSetting:true};
  assert.deepEqual(planSettings(old,install.settings),{changes:{},conflicts:['products']});
  await assert.rejects(buildFiles(paint,{site:paint.host,settings:old}),/冲突.*products/);
  await assert.rejects(buildFiles(paint,{site:pets.host,settings:{}}),/同一域名/);
  const same=await buildFiles(paint,{site:paint.host,settings:{...install.settings,ownSetting:true}});
  assert.deepEqual(JSON.parse(same['settings-delta.json']).settings,{});
})
test('browser runtime rejects wrong domains and engine preview without sending anything',async()=>{
  const {client}=compile(paint),f=fixture(paint,'https://other.example');
  await assert.rejects(createKit(client,f.platform).payments.catalog(),/wrong_site_or_preview/);
  f.platform.origin='https://'+paint.host;globalThis.GF_PREVIEW=1;
  try{await assert.rejects(createKit(client,f.platform).payments.catalog(),/wrong_site_or_preview/)}
  finally{delete globalThis.GF_PREVIEW}
  assert.deepEqual(f.db.paths,[])
})
test('order and trial records from one site cannot affect another sharing a storage backend',async()=>{
  const f=fixture(paint),g=fixture(pets);g.platform.local=f.platform.local;
  const a=createKit(compile(paint).client,f.platform),b=createKit(compile(pets).client,g.platform);
  const {asset,selection}=await a.prepare('photo');
  assert.notEqual(asset,(await b.prepare('photo')).asset);
  await a.payments.checkout(asset,(await a.payments.catalog())[0],{selection,confirmed:true,accountId:''});
  assert.ok(a.payments.pending());assert.equal(b.payments.pending(),null);
  await assert.rejects(b.payments.inspect(asset),/invalid_asset/)
})
test('deterministic bundle can be used directly with an ordinary window.GF; no prices or server keys in JS',async()=>{
  for(const config of [paint,pets,tiles]){
    const files=await buildFiles(config),meta=JSON.parse(files['manifest.json']);
    assert.deepEqual(files,await buildFiles(config));
    for(const [k,h] of Object.entries(meta.sha256))
      assert.equal(createHash('sha256').update(files[k]).digest('hex'),h);
    const code=files['browser.js'];
    assert.doesNotMatch(code,/KIE_API_KEY|AUTH_SHA256|api\.kie\.ai|prompt_template|(?:price":|price": )\d/);
    assert.ok(!code.includes(config.siteId));
    const f=fixture(config),page={structuredClone,document:{},location:{origin:f.platform.origin,pathname:'/'},
      localStorage:f.platform.local,GF:f.gf,fetch:f.route,Blob,URL,crypto,TextEncoder,AbortSignal};
    page.window=page;runInNewContext(code,page);
    const kit=page.GFSKit,{asset,selection}=await kit.prepare('demo');
    assert.equal(!!kit.ai,!!config.ai);const offer=(await kit.payments.catalog())[0];
    await kit.payments.checkout(asset,offer,{selection,confirmed:true,accountId:''});
    f.settle();assert.equal((await kit.payments.resume(asset,selection)).state,'ready');
    if(config.ai){
      const worker=await import('data:text/javascript;base64,'+Buffer.from(files['worker.mjs']).toString('base64'));
      const reply=await worker.default.fetch(new Request('https://worker.example/health'),{});
      assert.equal((await reply.json()).service,config.slug)
    }
  }
})
