import {createRuntime} from './runtime.mjs'
import {createPayments} from './payments.mjs'
import {createPreview} from './preview.mjs'
import {mountPanel} from './panel.mjs'
import {createKit} from './index.mjs'
import {compile,planSettings} from './config.mjs'
import {createRelay} from '../worker/relay.mjs'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'

const pack=x=>JSON.stringify(x,null,2)+'\n';
const version='1.1.0';
const digest=data=>createHash('sha256').update(data).digest('hex');

export async function buildFiles(config,existing){
  const {client,install,server}=compile(config);
  const fn=[createRuntime,createPayments,createPreview,mountPanel,createKit];
  if(!client.ai)fn[2]=function createPreview(){return null};
  const browser='// GeFeiSites checkout and preview · '+version+'\n;(()=>{\n"use strict";\n'+
    fn.map(f=>f.toString()).join('\n')+'\n'+
    'const site='+JSON.stringify(client).replace(/</g,'\\u003c')+';\n'+
    'if(window.GFSKit)throw new Error("duplicate_kit");\n'+
    'window.GFSKit=createKit(site);\n})();\n';
  const files={
    'browser.js':browser,
    'panel.css':await readFile(new URL('./panel.css',import.meta.url),'utf8'),
    'install.json':pack({site:client.host,...install})
  };
  if(existing!==undefined){
    if(existing.site!==client.host||!existing.settings||typeof existing.settings!=='object'||
       Array.isArray(existing.settings))throw new Error('请提供同一域名的现有设置 {site,settings}');
    const plan=planSettings(existing.settings,install.settings);
    if(plan.conflicts.length)throw new Error('现站配置冲突，请先核对 '+plan.conflicts.join(', '));
    files['settings-delta.json']=pack({site:client.host,settings:plan.changes});
  }
  if(server){
    files['worker.mjs']='// One deployment per site. Store secrets outside this bundle.\n'+
      createRelay.toString()+'\nexport default createRelay('+JSON.stringify(server)+');\n';
    files['wrangler.example.jsonc']=pack({
      name:'gfkit-'+client.slug,main:'worker.mjs',compatibility_date:'2026-01-01',
      vars:{GENERATION_ENABLED:'no'},
      d1_databases:[{binding:'TASKS',database_name:'gfkit-'+client.slug,database_id:'REPLACE_WITH_THIS_SITES_D1_ID'}]
    });
  }
  files['manifest.json']=pack({version,host:client.host,slug:client.slug,ai:!!client.ai,
    sha256:Object.fromEntries(Object.entries(files).map(([key,value])=>[key,digest(value)]))});
  return files
}
