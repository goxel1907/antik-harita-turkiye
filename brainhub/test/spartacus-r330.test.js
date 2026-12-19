const test=require('node:test'),assert=require('node:assert/strict');
const {exitContext,profile}=require('../microstructure-state');
const {createJevClient}=require('../jev-decision');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function sample(dir=1){
 const now=Math.floor(Date.now()/60000)*60000+500;
 const bars=Array.from({length:61},(_,i)=>({openTime:now-500-(61-i)*60000,closeTime:now-501-(60-i)*60000,
   low:98,high:102,open:100,close:100+(i-59)*dir*.01,quoteVolume:100,takerBuyQuote:50+30*dir}));
 const row={id:'p',sym:'ABCUSDT',side:dir===1?'LONG':'SHORT',priceFresh:true,curPx:100+dir,entry:100,pnlR:.6,mfeR:1.2,
   quoteEvidence:{last:{observedAt:now-1}},marketLiquidations:{symbol:'ABCUSDT',asOf:now-5,observed:{zones:[
   {price:100+dir*2,quote:110,lastAt:now-500,exchange:'Binance'},{price:100+3*dir,quote:800,lastAt:now+1},{price:99,quote:300,lastAt:now-3600001}]}}};
 return {row,bars,now};
}
for(const d of [1,-1])test('R330 signed ride and observed zones '+d,()=>{
 const f=sample(d),r=exitContext(f);
 assert.equal(r.flow,'FOLLOW');
 f.bars.at(-1).quoteVolume=51000;f.bars.at(-1).takerBuyQuote=51000*(.5+.3*d);
 assert.equal(exitContext(f).burst1m,'WITH');assert.equal(r.givebackR,.6);
 assert.equal(r.pastZone.price,100+d*2);assert.equal(r.pastZone.exchange,'Binance');
 assert.equal(r.canExecute,false);assert.equal(r.action,undefined);
 f.bars.at(-1).close=100-d;
 for(const c of f.bars.slice(-2))c.takerBuyQuote=c.quoteVolume*(.5-.3*d);
 assert.equal(exitContext(f).flow,'AGAINST');
});
test('R330 no stale/cross symbol, forged, gapped or forming evidence',()=>{
 const f=sample(),before=exitContext(f);
 f.bars.push({...f.bars.at(-1),close:500,closeTime:f.now+30000});
 assert.deepEqual(exitContext(f),before);
 f.row.marketLiquidations.symbol='OTHER';
 assert.equal(exitContext(f).pastZone,null);
 f.bars.splice(13,1);assert.equal(exitContext(f).flow,null);
 assert.equal(exitContext({...sample(),now:f.now+65000}),null);
 f.row.priceFresh=false;assert.equal(exitContext(f),null);
});
test('R330 profile uses previous 60 candles, no invented volume',()=>{
 const f=sample(),p=exitContext(f).vp;
 f.bars.at(-1).quoteVolume=9e9;
 assert.deepEqual(exitContext(f).vp,p);
 assert.ok(p.val<=p.poc&&p.poc<=p.vah);
 f.bars[2].quoteVolume=null;assert.equal(exitContext(f).vp,null);
 assert.equal(profile([]),null);
});
test('R330 JEV wire preserves evidence, stale quote clears it and JEV chooses',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r330-wire-'));
 fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');
 const f=sample();let sent;
 const client=createJevClient({root,clock:()=>f.now,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,i)=>{
 sent=JSON.parse(i.body);return new Response(JSON.stringify({answers:{pos_1:{choice:'HOLD_THESIS',confidence:.8,probabilities:{HOLD_THESIS:.8}}}}));}});
 f.row.exitContext=exitContext(f);
 const alt={canExecute:false,n:12,byTarget:{hold:{better:3,worse:9}},examples:[{sym:'EDENUSDT',stopGapUsd:5.08119,deltaByTargetR:{1:['STOP',-1.12346]}}]};
 const invoke=()=>client.sovereignSpartacusManage({openPositions:[f.row],brain:{exitAlternatives:alt}});
 const a=await invoke();
 assert.equal(a.posActions[0].action,'HOLD');
 assert.equal(client.budgetStatus().costBreakdown.manage.calls,1);
 assert.deepEqual(sent.state.record.openPositions[0].exitContext,f.row.exitContext);
 assert.deepEqual(sent.state.record.brain.exitAlternatives,alt);
 assert.ok(Buffer.byteLength(JSON.stringify(sent))<=48000);
 f.row.quoteEvidence.last.observedAt-=5000;await invoke();
 assert.equal(sent.state.record.openPositions[0].exitContext,null);
});
