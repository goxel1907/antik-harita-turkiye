'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createSpartacus,writeConfig}=require('../spartacus');
const {BinanceLiveTransport,PaperExchange,writeTradingMode}=require('../binance-live-transport');

function fixture({flatten=false,stopAcknowledgementLost=false,stopInitiallyMissing=false,limit=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-cmd-recovery-'));
  const dataDir=path.join(root,'data');
  const at=Date.parse('2026-12-03T14:20:00+03:00');
  const policy=writeConfig(root,{commanderScan:true,test:true,live:true,marginQuote:20,leverage:10,
    entryMode:limit?'SMART_LIMIT':'MARKET',makerGiris:false}); // R2544.311: taker kurtarma yolu; maker kurtarması spartacus-r311-maker-giris testinde
  const cand={sym:'SOLUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',px:100,stopPct:0.01,targetPct:0.02,closedAt:at-300001};
  let known=false, sent=0, placed=0, id=null, orderReads=0, stopReads=0, placedStopId, offset=0;
  const opts={root,dataDir,clock:()=>at+offset,autoTimers:false,armed:()=>true,testMode:()=>false,
    credentials:()=>({apiKey:'TESTKEY',apiSecret:'TESTSECRET'}),
    transport:{
      async _fetchJson(method,endpoint,{params={},validateSizing}={}){
        if(endpoint==='/fapi/v1/exchangeInfo')return {symbols:[{symbol:cand.sym,filters:[
          {filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001'},
          {filterType:'PRICE_FILTER',tickSize:'0.01'},
          {filterType:'MIN_NOTIONAL',notional:'5'}
        ]}]};
        if(endpoint==='/fapi/v1/leverage'){assert.equal(validateSizing().ok,true);return {leverage:10};}
        if(endpoint==='/fapi/v1/order'&&method==='POST'){
          assert.equal(validateSizing().ok,true);
          assert.ok(fs.existsSync(path.join(dataDir,'spartacus','commander-pending.json')));
          id=params.newClientOrderId;sent++;
          throw Object.assign(new Error('lost acknowledgement'),{requestSent:true});
        }
        if(endpoint==='/fapi/v1/order'&&method==='GET'){
          orderReads++;
          assert.equal(params.origClientOrderId,id);
          if(!known)throw new Error('network unavailable');
          return {symbol:cand.sym,clientOrderId:id,status:flatten?'EXPIRED':'FILLED',executedQty:flatten?'0':'1.999',avgPrice:'100.01'};
        }
        if(endpoint==='/fapi/v1/algoOrder'&&method==='GET'){
          stopReads++;
          assert.equal(params.clientAlgoId,placedStopId);
          if(stopInitiallyMissing&&placed===1)throw Object.assign(new Error('exact stop absent'),{body:{code:-2013}});
          return {symbol:cand.sym,clientAlgoId:placedStopId,algoId:71,algoStatus:'NEW',side:'SELL',
            positionSide:'BOTH',orderType:'STOP_MARKET',quantity:'1.999',triggerPrice:'99',reduceOnly:true};
        }
        if(endpoint==='/fapi/v3/positionRisk')return sent?[{symbol:cand.sym,positionSide:'BOTH',positionAmt:flatten?'0':'1.999'}]:[];
        return {};
      },
      async placeRunnerStop(stop){
        if(placedStopId)assert.equal(stop.clientAlgoId,placedStopId);
        placed++;placedStopId=stop.clientAlgoId;
        assert.ok(stop.triggerPrice<100);
        assert.equal(stop.quantity,1.999);
        if(stopAcknowledgementLost||(stopInitiallyMissing&&placed===1))return {ok:false,requestSent:true,reason:'LOST_STOP_ACK'};
        return {ok:true,algoId:71};
      }
    }};
  const open=scanner=>scanner.openLot({cand,book:{bid:99.99,ask:100.01,bq:100,aq:100},signalClosedAt:cand.closedAt,
    entryStyle:limit?'SMART_LIMIT':'MARKET_NOW',leverageWant:10,commanderPermit:{mode:'LIVE',policy}});
  return {opts,open,resolve:()=>{known=true;},advance:ms=>{offset+=ms;},stats:()=>({sent,placed,orderReads,stopReads})};
}

test('Commander persists an uncertain entry and reconciles its original order with a protective stop after restart',async()=>{
  const f=fixture();
  const first=createSpartacus(f.opts);
  const result=await f.open(first);
  assert.equal(result.reason,'SPARTACUS_COMMANDER_ENTRY_PENDING');
  assert.equal(first.hasCommanderExposure(),true);
  assert.equal(first.status().commanderPending.length,1);
  assert.equal(f.stats().sent,1);
  const restarted=createSpartacus(f.opts);
  assert.equal(restarted.hasCommanderExposure(),true);
  await f.open(restarted);
  assert.equal(f.stats().sent,1);
  f.resolve();
  await restarted.manageTick();
  assert.deepEqual(f.stats(),{sent:1,placed:1,orderReads:2,stopReads:0});
  assert.equal(restarted.status().commanderPending.length,0);
  assert.equal(restarted.status().open[0].stopOnExchange,true);
  assert.equal(restarted.status().open[0].qty,1.999);
});

test('Commander verifies a lost stop acknowledgement by its stable ID and never resends entry',async()=>{
  const f=fixture({stopAcknowledgementLost:true});
  const sp=createSpartacus(f.opts);
  f.resolve();
  assert.equal((await f.open(sp)).ok,true);
  assert.deepEqual(f.stats(),{sent:1,placed:1,orderReads:1,stopReads:1});
  assert.equal(sp.status().open[0].stopOnExchange,true);
});

test('Commander releases a terminal zero-fill IOC without market fallback',async()=>{
  const f=fixture({flatten:true,limit:true});
  const sp=createSpartacus(f.opts);
  f.resolve();
  assert.equal((await f.open(sp)).reason,'SPARTACUS_LIMIT_UNFILLED');
  assert.deepEqual(f.stats(),{sent:1,placed:0,orderReads:1,stopReads:0});
  assert.equal(sp.hasCommanderExposure(),false);
});

test('Commander resubmits a missing stop with the original ID only after the dispatch window',async()=>{
  const f=fixture({stopInitiallyMissing:true});
  f.resolve();
  const first=createSpartacus(f.opts);
  assert.equal((await f.open(first)).reason,'SPARTACUS_COMMANDER_STOP_PENDING');
  assert.deepEqual(f.stats(),{sent:1,placed:1,orderReads:1,stopReads:1});
  const restarted=createSpartacus(f.opts);
  await restarted.manageTick();
  assert.equal(f.stats().placed,1);
  f.advance(45001);
  await restarted.manageTick();
  assert.equal(f.stats().placed,2);
  assert.equal(f.stats().sent,1);
  assert.equal(restarted.status().open[0].stopOnExchange,true);
  assert.equal(restarted.status().commanderPending.length,0);
});

test('Real paper transport simulates IOC execution and exact stop lookup without real requests',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-cmd-paper-'));
  writeTradingMode(root,{mode:'TEST'});
  const paper=new PaperExchange({root,autoTick:false,priceOf:async()=>({bid:99.99,ask:100.01})});
  let realRequests=0;
  const transport=new BinanceLiveTransport({registry:{consume(){}},fetchImpl:async()=>{
    realRequests++; throw new Error('Unexpected real network request');
  }}).attachPaper(paper);
  const post=(endpoint,params)=>transport._fetchJson('POST',endpoint,{signed:true,params});
  const get=(endpoint,params)=>transport._fetchJson('GET',endpoint,{signed:true,params});
  const limit={symbol:'SOLUSDT',type:'LIMIT',timeInForce:'IOC',side:'BUY',quantity:'1',price:'100'};
  const expired=await post('/fapi/v1/order',{...limit,newClientOrderId:'SP-paper-expired'});
  assert.equal(expired.status,'EXPIRED');
  assert.equal(paper.summary().openPositions,0);
  const order=await post('/fapi/v1/order',{...limit,price:'100.02',newClientOrderId:'SP-paper-filled'});
  assert.equal(order.status,'FILLED');
  assert.equal(Number(order.avgPrice),100.01);
  assert.deepEqual(await get('/fapi/v1/order',{symbol:'SOLUSDT',origClientOrderId:'SP-paper-filled'}),order);
  const stop=await transport.placeRunnerStop({symbol:'SOLUSDT',side:'LONG',quantity:1,triggerPrice:98,clientAlgoId:'SP-paper-stop'});
  const algo=await get('/fapi/v1/algoOrder',{clientAlgoId:'SP-paper-stop'});
  assert.equal(algo.algoId,stop.algoId);
  assert.equal(algo.algoStatus,'NEW');
  assert.equal(realRequests,0);
});
