import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync,readdirSync,mkdirSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import sample from '../examples/paint.json' with {type:'json'}

const tool=fileURLToPath(new URL('../bin/site.mjs',import.meta.url));
function workspace(t){
  const cwd=mkdtempSync(join(tmpdir(),'site-kit-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const path=p=>join(cwd,p),read=p=>readFileSync(path(p),'utf8');
  const write=(p,v)=>writeFileSync(path(p),typeof v==='string'?v:JSON.stringify(v));
  function exec(ok,...params){
    const result=spawnSync(process.execPath,[tool,...params],{cwd,encoding:'utf8',timeout:15000});
    assert.ifError(result.error);
    assert.equal(result.status,ok?0:1,result.stderr);
    return result.stdout+result.stderr
  }
  return {ok:(...args)=>exec(true,...args),reject:(...args)=>exec(false,...args),read,write,path}
}
function fill(w,slug,mode){
  const site=structuredClone(sample);
  site.slug=slug;site.host=slug+'.example';
  if(mode==='payment')site.ai=null;
  if(mode==='paid')site.ai.trial=null;
  w.write('sites/'+slug+'/site.json',site);return site
}
for(const mode of ['free','payment','preview','paid']){
  test('scaffold, filtered checklist and non-overwrite: '+mode,t=>{
    const w=workspace(t),slug='demo-'+mode,dir='sites/'+slug+'/';
    w.ok('new',slug,mode);
    const card=w.read(dir+'brief.md'),list=w.read(dir+'launch.md');
    assert.ok(card.includes(slug));
    assert.doesNotMatch(card+list,/\{\{(slug|mode)\}\}|<!-- (pay|ai|trial|end)/);
    assert.equal(list.includes('收款与交付'),mode!=='free');
    assert.equal(list.includes('AI 增强'),mode==='preview'||mode==='paid');
    assert.equal(list.includes('免费预览与正式下载'),mode==='preview');
    w.write(dir+'brief.md','local edit');
    w.reject('new',slug,mode);
    assert.equal(w.read(dir+'brief.md'),'local edit');
    assert.match(w.ok('status',slug),/清单 0\//);
    w.write(dir+'launch.md',list.replace('[ ]','[x]'));
    assert.match(w.ok('status'),/清单 1\//);
    if(mode==='free'){
      assert.equal(existsSync(w.path(dir+'site.json')),false);
      assert.match(w.reject('build',slug,'v1'),/免费模式/);return
    }
    const blank=JSON.parse(w.read(dir+'site.json'));
    assert.equal(blank.products[0].price,null);
    assert.equal(blank.host,'');assert.equal(blank.siteId,'');
    if(blank.ai)assert.equal(blank.ai.budget.total,null);
    assert.match(w.reject('build',slug,'v1'),/待填.*域名.*商品价格/);
    fill(w,slug,mode);w.ok('build',slug,'v1');
    const built='dist/'+slug+'/v1/';
    const files=readdirSync(w.path(built));
    assert.equal(files.includes('worker.mjs'),mode!=='payment');
    const install=JSON.parse(w.read(built+'install.json'));
    assert.equal(install.tools?.length||0,mode==='preview'?2:mode==='paid'?1:0);
    assert.equal(!!install.adminOnly?.ai_upload_guest,mode==='preview');
    w.ok('verify',slug,'v1');
    w.reject('build',slug,'v1');
    w.write(built+'browser.js','changed');
    assert.match(w.reject('verify',slug,'v1'),/不匹配/);
    assert.equal(w.read(built+'browser.js'),'changed')
  })
}
test('multiple sites keep independent state and generated summaries reveal no brief text',t=>{
  const w=workspace(t);w.ok('new','alpha-map','free');w.ok('new','beta-map','payment');
  w.write('sites/alpha-map/brief.md','LOCAL_ONLY_BRIEF');
  const out=w.ok('status');
  assert.match(out,/alpha-map/);assert.match(out,/beta-map/);assert.doesNotMatch(out,/LOCAL_ONLY_BRIEF/);
  assert.match(w.ok('status','beta-map'),/待填.*站点 ID/)
})
test('mode mismatch and existing product conflicts fail before output',t=>{
  const w=workspace(t);w.ok('new','scenery','paid');fill(w,'scenery','preview');
  assert.match(w.reject('build','scenery','r1'),/收费模式/);
  const cfg=fill(w,'scenery','paid');
  w.write('sites/scenery/current-settings.json',{site:cfg.host,settings:{products:[]}});
  assert.match(w.reject('build','scenery','r1'),/冲突/);
  assert.equal(existsSync(w.path('dist/scenery/r1')),false);
  w.write('sites/scenery/current-settings.json',{site:cfg.host,settings:{accounts:true}});
  w.ok('build','scenery','r1');w.ok('verify','scenery','r1');
  assert.ok(!Object.hasOwn(JSON.parse(w.read('dist/scenery/r1/settings-delta.json')).settings,'accounts'))
})
test('reject unsafe names, missing project, invalid JSON and additional output',t=>{
  const w=workspace(t);assert.match(w.ok('status'),/还没有/);
  w.reject('new','../bad','paid');w.reject('new','example','oops');w.reject('status','ghost');
  w.ok('new','maplab','payment');w.write('sites/maplab/site.json','NOT_JSON_PRIVATE');
  const err=w.reject('build','maplab','v1');assert.doesNotMatch(err,/NOT_JSON_PRIVATE/);
  fill(w,'maplab','payment');w.reject('build','maplab','../v1');w.ok('build','maplab','v1');
  w.write('dist/maplab/v1/extra.txt','LOCAL_ONLY');
  assert.match(w.reject('verify','maplab','v1'),/数量/)
})
test('refuse symlinks in local project and output directories',{skip:process.platform==='win32'},t=>{
  const w=workspace(t);mkdirSync(w.path('outside'));mkdirSync(w.path('sites'));
  symlinkSync(w.path('outside'),w.path('sites/other'));
  assert.match(w.reject('status','other'),/符号链接/);
  w.ok('new','maplab','payment');fill(w,'maplab','payment');
  symlinkSync(w.path('outside'),w.path('dist'));
  assert.match(w.reject('build','maplab','v1'),/符号链接/);
  assert.deepEqual(readdirSync(w.path('outside')),[])
})
