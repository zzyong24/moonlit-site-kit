import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,readdir,stat,mkdtemp,rm,copyFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {resolve,relative,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {buildFiles} from '../src/bundle.mjs'
import example from '../examples/paint.json' with {type:'json'}

const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFile(resolve(root,name),'utf8');
test('handbook: every relative link resolves inside the repository',async()=>{
  let links=0;
  for(const dir of ['.','docs','templates']){
    for(const file of await readdir(resolve(root,dir))){
      if(!file.endsWith('.md'))continue;
      const name=join(dir,file);
      const markdown=await read(name);
      assert.ok(markdown.startsWith('# '),name);
      assert.equal((markdown.match(/^\x60{3}/gm)||[]).length%2,0,name);
      for(const [,url] of markdown.matchAll(/\]\(([^)]+)\)/g)){
        if(url.startsWith('https://'))continue;
        const to=resolve(root,dirname(name),url);
        assert.ok(!relative(root,to).startsWith('..'),name);
        assert.ok((await stat(to)).isFile(),name+' → '+url);links++
      }
    }
  }
  assert.ok(links>=15)
})
test('release metadata and browser demo reference the shipped files',async()=>{
  const pkg=JSON.parse(await read('package.json'));
  const files=await buildFiles(example);
  assert.equal(JSON.parse(files['manifest.json']).version,pkg.version);
  for(const [,file] of (await read('demo/index.html')).matchAll(/(?:href|src)="\/((?:demo|src)\/[^"]+)"/g))
    assert.ok((await stat(resolve(root,file))).isFile(),file);
  assert.equal(pkg.private,true)
})
test('template excludes local projects, credentials, build output and logs',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'check-template-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const invoke=(...args)=>spawnSync('git',args,{cwd:folder,encoding:'utf8'});
  const init=invoke('init','--quiet');
  if(init.error?.code==='ENOENT'){t.skip('Git unavailable in this runtime');return}
  assert.equal(init.status,0);
  await copyFile(resolve(root,'.gitignore'),resolve(folder,'.gitignore'));
  const paths=['sites/demo/brief.md','sites/demo/site.json','sites/demo/lesson.md',
    'dist/site/v1/browser.js','private/notes.txt','.env','.env.local','.dev.vars',
    'wrangler.jsonc','settings.local.json','secret.json','fake.pem','traces.har','report.log'];
  const result=invoke('-c','core.excludesFile=','check-ignore','--no-index','--',...paths);
  assert.equal(result.status,0);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/),paths)
})
