import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
const routes=new Set(['demo/index.html','demo/main.mjs','demo/fixture.mjs','demo/style.css',
  'src/config.mjs','src/runtime.mjs','src/payments.mjs','src/preview.mjs','src/panel.mjs',
  'src/index.mjs','src/panel.css','examples/paint.json','examples/tiles.json']);
const types={html:'text/html',css:'text/css',mjs:'text/javascript',json:'application/json'};
const port=Number(process.argv[2]??4173);
if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid loopback port');
const server=createServer(async(req,res)=>{
  const fail=()=>{res.writeHead(404);res.end('Not found')};
  try{
    if(req.method!=='GET'||req.headers.host!=='127.0.0.1:'+server.address().port)return fail();
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    const file=path==='/'?'demo/index.html':path.slice(1);
    if(!routes.has(file))return fail();
    const body=await readFile(new URL('../'+file,import.meta.url));
    res.writeHead(200,{'content-type':types[file.split('.').pop()]+'; charset=utf-8',
      'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"});
    res.end(body)
  }catch{fail()}
});
server.listen(port,'127.0.0.1',()=>console.log('Offline demo: http://127.0.0.1:'+server.address().port+'/'));
