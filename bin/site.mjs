#!/usr/bin/env node
// The launch notebook never sends requests, deploys resources or writes to git.
import {mkdir,readFile,writeFile,readdir,lstat} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {validSlug,validate} from '../src/config.mjs'
import {buildFiles} from '../src/bundle.mjs'

const modes={
  free:'免费工具，无支付与云端 AI',
  payment:'仅支付，按作品兑换下载',
  preview:'一次 AI 预览，下载时付费',
  paid:'解锁后再用已购 AI 额度'
};
const help=[
  'node bin/site.mjs new <slug> <free|payment|preview|paid>',
  'node bin/site.mjs status [slug]',
  'node bin/site.mjs build <slug> <version>',
  'node bin/site.mjs verify <slug> <version>',
  '所有操作都在本机。首次构建前先填写本站资料。'
].join('\n');
const here=process.cwd();
const dataDir=resolve(here,'sites');
const root=slug=>join(dataDir,slug);
const asJson=x=>JSON.stringify(x,null,2)+'\n';
async function local(path){
  const s=await lstat(path);
  if(s.isSymbolicLink())throw Error('请使用普通目录和文件，跳过符号链接。')
  return s;
}
async function read(path){
  const s=await local(path);
  if(!s.isFile()||s.size>1_000_000)throw Error('需要小于 1 MB 的普通文件。');
  return readFile(path,'utf8')
}
async function json(path){
  const raw=await read(path);
  try{return JSON.parse(raw)}catch{throw Error('JSON 格式有误，请在本地检查。')}
}
async function ensureDir(path){
  try{await mkdir(path)}catch(e){if(e.code!=='EEXIST')throw e}
  if(!(await local(path)).isDirectory())throw Error('需要目录。')
}
async function template(name){
  return readFile(new URL('../templates/'+name+'.md',import.meta.url),'utf8')
}
function checkName(slug){
  if(!validSlug(slug))throw Error('短名使用 3 至 20 位小写字母、数字和连字符，以字母开头，末尾不加连字符。')
}
function scaffold(slug,mode){
  const config={slug,host:'',siteId:'',note:'Download',
    products:[{key:slug+'-single',name:'One download',price:null,credits:1}],ai:null};
  if(mode!=='payment'){
    config.ai={prompt:'',framing:[],trial:mode==='paid'?null:{daily:null,total:null,network:1},
      paid:{daily:null,network:1},budget:{daily:null,total:null}};
  }
  return config;
}
async function create(slug,mode){
  checkName(slug);
  if(!Object.hasOwn(modes,mode))throw Error(help);
  const ai=['paid','preview'].includes(mode),pay=mode!=='free';
  const sections=['brief','launch','lesson'];
  const files={'project.json':asJson({slug,mode})};
  if(pay)files['site.json']=asJson(scaffold(slug,mode));
  for(const section of sections){
    files[section+'.md']=(await template(section))
      .replaceAll('{{slug}}',slug).replaceAll('{{mode}}',modes[mode])
      .replace(/<!-- (pay|ai|trial) -->\n([\s\S]*?)<!-- end -->\n/g,
        (_,part,body)=>({pay,ai,trial:mode==='preview'}[part]?body:''));
  }
  await ensureDir(dataDir);
  await mkdir(root(slug));
  for(const [file,data] of Object.entries(files))await writeFile(join(root(slug),file),data,{flag:'wx',mode:0o600});
  console.log('已创建 sites/'+slug+' · '+modes[mode]);
  console.log('先填 brief.md 并验证一份样品。查看进度用 npm run status -- '+slug);
}
async function profile(slug){
  checkName(slug);await local(dataDir);await local(root(slug));
  const p=await json(join(root(slug),'project.json'));
  if(p?.slug!==slug||!Object.hasOwn(modes,p.mode))throw Error('项目名称或模式不匹配。');
  return p.mode
}
async function configFor(slug,mode){
  const draft=await json(join(root(slug),'site.json'));
  const missing=[];
  if(!draft?.host)missing.push('正式域名');
  if(!draft?.siteId)missing.push('哥飞站点 ID');
  if(!Array.isArray(draft?.products)||!draft.products.length||draft.products.some(p=>p?.price==null))
    missing.push('商品价格（美分）');
  if(mode!=='payment'){
    if(!draft?.ai?.prompt)missing.push('图片提示词');
    if(!draft?.ai?.framing?.length)missing.push('取景选项');
    const a=draft?.ai;
    if(a?.budget?.daily==null||a?.budget?.total==null||a?.paid?.daily==null||
      (mode==='preview'&&(a?.trial?.daily==null||a?.trial?.total==null)))missing.push('AI 用量上限');
  }
  if(missing.length)throw Error('待填 '+missing.join('、'));
  const cfg=validate(draft);
  if(cfg.slug!==slug)throw Error('配置中的短名与目录不符。');
  const actual=cfg.ai===null?'payment':cfg.ai.trial?'preview':'paid';
  if(actual!==mode)throw Error('配置与收费模式不一致。');
  return cfg;
}
async function status(slug){
  const mode=await profile(slug);
  const list=(await read(join(root(slug),'launch.md'))).match(/^- \[[xX ]\] .+$/gm)||[];
  const done=list.filter(s=>s[3]!==' ').length;
  let conf='无须接入商业组件';
  if(mode!=='free'){
    try{await configFor(slug,mode);conf='配置格式通过，服务需另验'}
    catch(e){conf=e.code?'缺少配置文件':e.message}
  }
  console.log(slug+' · '+modes[mode]+' · 清单 '+done+'/'+list.length+' · '+conf)
}
async function list(){
  let dirs;
  try{await local(dataDir);dirs=await readdir(dataDir,{withFileTypes:true})}catch(e){
    if(e.code!=='ENOENT')throw e;
    dirs=[]
  }
  const valid=dirs.filter(d=>d.isDirectory()&&validSlug(d.name)).map(d=>d.name).sort();
  if(!valid.length)console.log('还没有项目。试试 npm run new -- color-map preview');
  for(const slug of valid)try{await status(slug)}catch{console.log(slug+' · 项目资料缺失或格式有误')}
}
async function bundle(action,slug,version){
  const mode=await profile(slug);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/.test(version))throw Error('版本名无效。');
  if(mode==='free')throw Error('免费模式只生成开站资料，无商业组件需要构建。');
  const cfg=await configFor(slug,mode);
  const settingsPath=join(root(slug),'current-settings.json');
  let existing;
  try{existing=await json(settingsPath)}catch(e){if(e.code!=='ENOENT')throw e}
  const files=await buildFiles(cfg,existing);
  const dist=resolve(here,'dist'),parent=join(dist,slug),target=join(parent,version);
  if(action==='build'){
    await ensureDir(dist);await ensureDir(parent);
    await mkdir(target);
    for(const [file,data] of Object.entries(files))await writeFile(join(target,file),data,{flag:'wx',mode:0o600});
    console.log('已构建 dist/'+slug+'/'+version+'。没有执行部署。');
    if(!existing)console.log('未提供现站设置，未做冲突核对。')
  }else{
    await local(dist);await local(parent);await local(target);
    const actual=(await readdir(target)).filter(n=>n!=='.DS_Store'&&!n.startsWith('._'));
    if(actual.length!==Object.keys(files).length)throw Error('输出目录文件数量有变动。');
    for(const [file,data] of Object.entries(files)){
      if(data!==await read(join(target,file)))throw Error('产物不匹配，检查 '+file)
    }
    console.log('校验通过 · '+Object.keys(files).length+' 个文件 · 本地构建，未验证线上状态。')
  }
}
async function main(args){
  const [action,slug,option]=args;
  if(args.length===0||['help','-h','--help'].includes(action))return console.log(help);
  if(action==='new'&&args.length===3)return create(slug,option);
  if(action==='status'&&args.length<=2)return slug?status(slug):list();
  if(['build','verify'].includes(action)&&args.length===3)return bundle(action,slug,option);
  throw Error(help)
}
main(process.argv.slice(2)).catch(e=>{
  console.error(e.code==='EEXIST'?'已有同名项目或版本，原文件未改动。':
    e.code==='ENOENT'?'找不到项目或所需文件。':e.code?'本地文件操作失败。':e.message);
  process.exitCode=1
})
