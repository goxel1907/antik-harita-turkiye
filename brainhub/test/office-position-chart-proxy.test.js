'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{spawn}=require('node:child_process'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
test('actual Office forwards SVG, source timestamp and permits blob images; fresh bypasses cache',async()=>{
 let calls=0;const stamp='2026-12-04T12:00:00.000Z';
 const upstream=http.createServer((req,res)=>{assert.match(req.url,/view=position/);calls++;res.writeHead(200,{'content-type':'image/svg+xml','x-chart-generated-at':stamp});res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-office-chart-'));
 const child=spawn(process.execPath,['-e',"const {server}=require('./office-dashboard/office-server');server.listen(0,'127.0.0.1',()=>process.send(server.address().port));"],{cwd:path.join(__dirname,'..'),env:{...process.env,BRAINHUB_URL:'http://127.0.0.1:'+upstream.address().port,BRAINHUB_ROOT:root,BRAINHUB_BACKUP_ROOT:root,BRAINHUB_CLIENT_TOKEN:'fixture-only',OFFICE_KEY:'',OFFICE_HOST:'127.0.0.1',OFFICE_ACCOUNT:'0'},stdio:['ignore','ignore','pipe','ipc']});
 try{
 const port=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Office fixture startup timeout')),8000);child.once('message',p=>{clearTimeout(timer);resolve(p)});child.once('error',reject)});
 const base='http://127.0.0.1:'+port,url=base+'/api/chart?symbol=SOLUSDT&tf=15m&mode=sade&source=spartacus&view=position';
 for(let i=0;i<2;i++){const r=await fetch(url);assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/svg+xml');assert.equal(r.headers.get('x-chart-generated-at'),stamp);assert.match(await r.text(),/<svg/);}assert.equal(calls,1);
 await (await fetch(url+'&fresh=1')).text();assert.equal(calls,2);
 const html=await fetch(base+'/');assert.match(html.headers.get('content-security-policy'),/img-src 'self' data: blob:/);await html.text();
 }finally{child.kill();await new Promise(r=>upstream.close(r));}
});
