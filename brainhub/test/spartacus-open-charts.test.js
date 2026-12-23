'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(){
 const source=fs.readFileSync(path.join(__dirname,'../office-dashboard/public/office.html'),'utf8');const start=source.indexOf('/* SP_POSITION_CHARTS_START */'),end=source.indexOf('/* SP_POSITION_CHARTS_END */');assert.ok(start>=0&&end>start,'open-position chart controller exists');
 const events=[];
 class El{setAttribute(k,v){this[k]=v}removeAttribute(k){delete this[k]}addEventListener(k,fn){this.listeners??={};this.listeners[k]=fn}showModal(){this.open=true}close(){this.open=false;events.push(()=>this.listeners?.close?.())}constructor(){this.dataset={};this.children=[];this.parts=new Map();this.hidden=false;this.classList={toggle(){}};}querySelector(k){if(!this.parts.has(k))this.parts.set(k,new El());return this.parts.get(k)}appendChild(n){if(n.parentElement)n.remove();this.children.push(n);n.parentElement=this;return n}remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(x=>x!==this);this.parentElement=null}}
 const host=new El(),grid=new El();let clock=1000,interval,requests=[],responses=[],revoked=[];
 const document={body:new El(),hidden:false,getElementById:id=>id==='spPositionCharts'?host:id==='spPositionChartsGrid'?grid:null,createElement:()=>new El(),addEventListener(){},removeEventListener(){}};
 const scope={console,URLSearchParams,AbortController,Date};vm.runInNewContext(source.slice(start,end)+';this.create=spCreatePositionCharts;',scope);
 const controller=scope.create({document,now:()=>clock,fetch:async(url,opts)=>{requests.push({url,opts});return await new Promise((resolve,reject)=>{responses.push((ok=true)=>resolve({ok,headers:{get:()=> 'image/png'},blob:async()=>({})}));opts.signal.addEventListener('abort',()=>reject(new Error('aborted')));});},URL:{createObjectURL:()=> 'blob:fixture-'+Math.random(),revokeObjectURL:u=>revoked.push(u)},Image:class{async decode(){}},setInterval:fn=>{interval=fn;return 1},clearInterval:()=>{interval=null},setTimeout:()=>1,clearTimeout(){}});
 return {controller,document,host,grid,requests,responses,revoked,tick(ms=16000){clock+=ms;interval?.()},async flush(){for(let i=0;i<12;i++)await Promise.resolve();for(const fn of events.splice(0))fn()}};
}
const positions=n=>Array.from({length:n},(_,i)=>({id:'position-'+i,sym:'T'+i+'USDT',side:i%2?'SHORT':'LONG',entry:100,stop:99,target:102}));
test('all open positions get 15m charts without a two-position cap, with bounded requests',async()=>{
 const f=fixture();f.controller.sync(positions(4));assert.equal(f.grid.children.length,4);assert.equal(f.requests.length,2);assert.ok(f.requests.every(x=>x.url.includes('tf=15m')&&x.url.includes('source=spartacus')&&x.url.includes('pos=1')));
 f.responses[0]();await f.flush();assert.equal(f.requests.length,3);f.controller.dispose();
});
test('snapshot rerenders preserve existing cards and images; closed positions cancel loading',async()=>{
 const f=fixture();f.controller.sync(positions(2));const first=f.grid.children[0];f.responses[0]();f.responses[1]();await f.flush();f.controller.sync(positions(2));assert.equal(f.grid.children[0],first);assert.equal(f.requests.length,2);
 f.tick();assert.equal(f.requests.length,4);f.controller.sync([positions(2)[1]]);assert.equal(f.grid.children.length,1);assert.equal(f.requests[2].opts.signal.aborted,true);f.controller.sync([]);assert.equal(f.host.hidden,true);f.controller.dispose();
});
test('hidden pages do not fetch and invalid symbols cannot reach chart routes',async()=>{
 const f=fixture();f.document.hidden=true;f.controller.sync([...positions(1),{id:'bad',sym:'BTCUSDT&evil=1'}]);assert.equal(f.grid.children.length,1);assert.equal(f.requests.length,0);f.document.hidden=false;f.tick();assert.equal(f.requests.length,1);f.controller.dispose();
});

test('a failed refresh preserves the previous image and shows its age',async()=>{
 const f=fixture();f.controller.sync(positions(1));f.responses[0]();await f.flush();const card=f.grid.children[0],image=card.querySelector('.sp-pc-img'),url=image.src;
 f.tick();f.responses[1](false);await f.flush();assert.equal(image.src,url);assert.equal(card.querySelector('.sp-pc-status').dataset.state,'error');assert.match(card.querySelector('.sp-pc-status').textContent,/son görüntü/);f.controller.dispose();
});
test('slow failing charts do not starve other open positions',async()=>{
 const f=fixture();f.controller.sync(positions(4));f.tick(21000);f.responses[0](false);await f.flush();assert.match(f.requests[2].url,/symbol=T2USDT/);f.controller.dispose();
});

test('position view uses only Binance 15m candles and overlays the matching open position',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8'),start=source.indexOf("    if(req.method==='GET'&&u.pathname==='/chart/png'){"),end=source.indexOf("    if(req.method==='GET'&&u.pathname==='/leader/committee'){",start);
 let direct=0,atomic=0,options,open=true,fallback=0;
 const scope={market:{validSymbol:s=>/^[A-Z0-9]+USDT$/.test(s),chartContext:async(s,tf,bars)=>{direct++;assert.equal(tf,'15m');return {candles:[],analysis:{}}},atomicMirrorContext:async()=>{atomic++;return {chart:{},symbolContext:{}}},renderPositionChartSvg:(_c,o)=>{options=o;return '<svg/>'}},spartacus:{status:()=>({open:open?[{sym:'SOLUSDT',side:'LONG',entry:100,stop:99,target:102,curPx:101,openedAt:1000}]:[]})},live:{positionsStatus:()=>{fallback++;return {open:[]}}},getMirrorSnapshot(){},rememberMirrorSnapshot(){},mirrorHtfLevels:()=>[],send:(_r,status,data)=>({status,data}),sendBuffer:(_r,status,data)=>({status,data}),res:{},URL,Buffer};
 vm.runInNewContext(source.match(/const spSabitHedef=.*;/)[0]+'this.run=async function(req,u){'+source.slice(start,end)+'}',scope);
 const result=await scope.run({method:'GET'},new URL('http://local/chart/png?symbol=SOLUSDT&tf=15m&mode=sade&source=spartacus&view=position&bars=64'));
 assert.equal(result.status,200);assert.equal(direct,1);assert.equal(atomic,0);assert.equal(options.entryPrice,100);assert.equal(options.stopPrice,99);
 open=false;const closed=await scope.run({method:'GET'},new URL('http://local/chart/png?symbol=SOLUSDT&tf=15m&mode=sade&source=spartacus&view=position&bars=64'));assert.equal(closed.status,409);assert.equal(fallback,0);
});
test('position chart details show remaining-quantity gross PnL and actual stop state without inventing liquidation',()=>{
 const f=fixture();f.controller.sync([{...positions(1)[0],side:'SHORT',entry:100,curPx:90,qty:3,initialStop:110,stop:98,target:80,pnlR:1,stopPhase:'BASABAS',stopMoves:2,partialDone:true,stopOnExchange:true}]);
 const t=f.grid.children[0].querySelector('.sp-pc-levels').textContent;assert.match(t,/\+30.00 USDT/);assert.match(t,/110 → Güncel SL: 98/);assert.match(t,/Başabaş/);assert.match(t,/net sonuç doğrulanamadı/);assert.match(t,/Likidasyon fiyatı: alınamadı/);f.controller.dispose();
});
test('unknown price does not become zero PnL',()=>{
 const f=fixture();f.controller.sync([{...positions(1)[0],curPx:null,qty:3}]);assert.match(f.grid.children[0].querySelector('.sp-pc-levels').textContent,/K\/Z: alınamadı/);f.controller.dispose();
});

test('disposing an open zoom dialog handles its asynchronous close event',async()=>{
 const f=fixture();f.controller.sync(positions(1));f.responses[0]();await f.flush();f.grid.children[0].querySelector('.sp-pc-expand').onclick({preventDefault(){}});assert.equal(f.document.body.children[0].open,true);f.controller.dispose();await f.flush();assert.equal(f.document.body.children.length,0);
});

test('verified partial result and stale liquidation are distinctly labelled',()=>{
 const f=fixture();f.controller.sync([{...positions(1)[0],partialDone:true,partialRealized:{verified:true,netUsd:7.192},liquidation:{available:true,current:false,liquidationPrice:80,observedAt:1000}}]);const text=f.grid.children[0].querySelector('.sp-pc-levels').textContent;assert.match(text,/Kısmi gerçekleşen net: \+7.19 USDT/);assert.match(text,/fonlama hariç/);assert.match(text,/Borsa likidasyon fiyatı: 80 · ESKİ VERİ/);f.controller.dispose();
});

test('card shows structural stop risk rather than the old fixed 0.65 percent estimate',()=>{
 const f=fixture();f.controller.sync([{...positions(1)[0],entry:.1175033348880597,initialStop:.11435,origQty:4288,marginQuote:42}]);assert.match(f.grid.children[0].querySelector('.sp-pc-levels').textContent,/Başlangıç riski \(brüt\): \+13.52 USDT/);f.controller.dispose();
});
