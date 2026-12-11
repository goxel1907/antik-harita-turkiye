'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createSpartacus,writeConfig,filledEntryRisk,correctLessonRisk,createSpartacusBrain}=require('../spartacus');
test('AT small actual fill uses original executed size, never allocated margin',()=>{
 const r=filledEntryRisk({origQty:37,qty:37,entryPrice:.15144,slPct:.019205309,marginQuote:17,leverage:10});
 assert.ok(Math.abs(r.riskUsd-.1076127)<1e-7);assert.equal(r.initialQty,37);
 assert.equal(Math.round(-.0592/r.riskUsd*10000)/10000,-.5501);
});
test('partial exits and stop moves do not shrink original R; missing size stays unknown',()=>{
 assert.equal(filledEntryRisk({origQty:10,qty:6,partialDone:true,entryPrice:100,slPct:.02,stopPx:101}).riskUsd,20);
 assert.equal(filledEntryRisk({qty:6,partialDone:true,entryPrice:100,slPct:.02}).riskUsd,null);
 for(const bad of [0,-1,Infinity,null])assert.equal(filledEntryRisk({origQty:10,entryPrice:100,slPct:bad}).riskUsd,null);
});
test('historical correction preserves source record and is idempotent',()=>{
 const x={id:'AT',qty:37,entry:.15144,slPct:.019205309,netUsd:-.0592,rMultiple:-.0181,fillsVerified:true,exitQuantityComplete:true};
 const y=correctLessonRisk(x);assert.equal(y.rMultiple,-.5501);assert.equal(y.riskAudit.previousR,-.0181);
 assert.equal(x.rMultiple,-.0181);assert.deepEqual(correctLessonRisk(y),y);
 assert.equal(correctLessonRisk({...x,fillsVerified:false}).rMultiple,-.0181);
});
test('closed partial lot records initial fill risk and fee adjusted net R',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-fill-risk-'));
 writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});
 const sp=createSpartacus({root,dataDir:path.join(root,'data'),autoTimers:false,clock:()=>100000,testMode:()=>true,armed:()=>true,
 credentials:()=>({apiKey:'FAKE',apiSecret:'FAKE'}),transport:{async _fetchJson(){return [
 {id:1,time:99000,side:'SELL',qty:'4',price:'102',realizedPnl:'8',commission:'.1'},
 {id:2,time:99000,side:'SELL',qty:'6',price:'103',realizedPnl:'18',commission:'.2'}];},async cancelAlgoOrder(){return {ok:true};}}});
 const lot={id:'p',mode:'TEST',sym:'SOLUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',status:'OPEN',openedAt:99000,
 entryPrice:100,origQty:10,qty:6,partialDone:true,stopAlgoId:null,marginQuote:200,leverage:10,slPct:.02,stopPx:102,initialStopPx:98};
 sp._test.lots.set(lot.id,lot);await sp._test.finalize(lot,'KAR_STOPU');
 const x=sp.status().recentTrades.find(x=>x.id==='p');assert.equal(x.riskUsd,20);assert.equal(x.rMultiple,1.285);assert.equal(x.netUsd,25.7);
});
test('brain reads corrected historical R without modifying original file',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sp-risk-history-'));fs.mkdirSync(path.join(dir,'spartacus'));
 const file=path.join(dir,'spartacus/spartacus-lessons.json');
 const text=JSON.stringify([{id:'AT',mode:'LIVE',sym:'ATUSDT',side:'LONG',qty:37,entry:.15144,slPct:.019205309,netUsd:-.0592,rMultiple:-.0181,fillsVerified:true,exitQuantityComplete:true}]);fs.writeFileSync(file,text);
 const brain=createSpartacusBrain({dataDir:dir});assert.equal(brain.all()[0].rMultiple,-.5501);assert.equal(fs.readFileSync(file,'utf8'),text);
});
