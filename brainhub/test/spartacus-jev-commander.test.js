'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createJevClient, prepareDecisionRequest, protectedCoreTruth } = require('../jev-decision');
const { expandMarketPacket } = require('../jev-wire-market');
const { createSpartacus, evaluateCandidate, readConfig, writeConfig } = require('../spartacus');
const engine = require('../engine');
const { marketPacket } = require('../jev-market-packet');

test('Commander delivers production-sized BTC context with exact local plans and latest market measurements', () => {
  const frame = {available:true,fresh:true,asOf:1796306399999,close:100,trend:'UP',
    closedCandle:{close:100},priceAction:{breakout:99.9},patterns:[{side:'LONG',geometry:{level:99.7}}],
    recentFairValueGaps:[{low:98,high:99,touched:false}],
    smcContext:{fairValueGaps:[{low:98,high:99},{low:102,high:103}]}};
  const timeframes=['1m','3m','5m','15m','30m','45m','1h','4h','1d'];
  const rawHistory=Object.fromEntries(timeframes.map(tf=>[tf,Array.from({length:96},(_,i)=>({
    openTime:1796306399999-i*60000,open:100,high:101,low:99,close:100,volume:12345
  }))]));
  const core={symbol:'SOLUSDT',coreFrames:{'5m':{...frame,asOf:frame.asOf-300000},'15m':frame},
    timingFrames:{'1m':frame},higherContext:{'4h':frame},microstructure:{bid:99.99,ask:100.01},
    chartOverlayLevels:{'15m':{breakoutEvidence:{available:true,eventCount:3,events:[1,2,3].map(at=>({
      type:'WICK_SWEEP_REJECTION',at,breakAt:at-1,source:'PRIOR20_HIGH',level:100+at
    }))}}},
    global:{btc:{available:true,asOf:1796306399999,source:'BINANCE',frames:Object.fromEntries(timeframes.map(tf=>[tf,frame])),rawFrames:rawHistory}}};
  const record={contract:'SPARTACUS_COMMANDER_V1',symbol:'SOLUSDT',ownerTF:'15m',
    executablePlans:{LONG:{px:100,stopPx:99.7,tp1R:100.3}},
    evidence:{chart:{formations:[{name:'WEDGE'}]},office:{marginQuote:30,leverage:10},timing:{packedAt:1796306401000},
      agents:{goxel:{LONG:{against:2}},committee:{majority:'WAIT'}},
      githubReferences:[{repo:'example/trade',url:'https://github.com/example/trade'}],
      binance:{book:{bid:99.99,ask:100.01}}}};
  const before={state:{coreMarketPacket:core,record},questions:{decision:{type:'choice',criteria:{WAIT:'Wait',LONG:'Buy'}}}};
  const result=prepareDecisionRequest(before);
  assert.equal(result.ok,true,result.diagnostics.blockReason);
  assert.ok(result.diagnostics.bytes<=48000);
  assert.equal(result.diagnostics.coreTruthProtected,true);
  assert.deepEqual(result.body.state.record,record);
  const sent=expandMarketPacket(result.body.state.coreMarketPacket);
  assert.equal(sent.coreFrames['15m'].closedCandle.close,100);
  assert.equal(sent.coreFrames['15m'].fresh,true);
  assert.equal(sent.coreFrames['5m'].fresh,false);
  assert.deepEqual(sent.chartOverlayLevels['15m'].breakoutEvidence.events.map(e=>[e.at,e.breakAt,e.source,e.level]),
    [[3,2,'PRIOR20_HIGH',103],[2,1,'PRIOR20_HIGH',102]]);
  assert.deepEqual(sent.coreFrames['15m'].patterns,frame.patterns);
  assert.deepEqual(sent.coreFrames['15m'].recentFairValueGaps,frame.recentFairValueGaps);
  assert.deepEqual(sent.coreFrames['15m'].smcContext.fairValueGaps,[{low:102,high:103}]);
  assert.deepEqual(sent.microstructure,core.microstructure);
  assert.deepEqual(Object.keys(sent.global.btc.frames),timeframes);
  assert.equal(sent.global.btc.frames['4h'].trend,'UP');
  assert.equal(Object.hasOwn(sent.global.btc,'rawFrames'),false);
  assert.deepEqual(protectedCoreTruth(JSON.parse(result.serialized)),protectedCoreTruth(result.body));
  assert.equal(core.global.btc.rawFrames['1m'].length,96);
});

test('Commander fits an oversized request by abbreviating sourced notes while keeping actionable facts',()=>{
  const coreMarketPacket={symbol:'SOLUSDT',coreFrames:{'15m':{available:true,asOf:1796306399999}},
    levelMap:{counterpart:'x'.repeat(39000),nearestSupport:99.7},
    global:{btc:{available:true,frames:{'15m':{available:true,close:100.5,ema20:100,closedCandle:{close:100.5}},
      '4h':{available:true,asOf:1796306399999,close:100.5,trend:'UP',ema20:99}}}},
    higherContext:{'4h':{available:true,asOf:1796306399999,closedCandle:{open:98,high:102,low:97,close:100},
      patterns:[{type:'DOUBLE_TOP',side:'SHORT',neckline:99.5,geometry:{debugShape:'x'.repeat(500)}}],
      keyLevels:{fib618:99.2,nearestFvg:{side:'BULL',low:99,high:99.4}}}}};
  const evidence={binance:{book:{bid:99.99,ask:100.01}},office:{leverage:10},agents:{committee:{majority:'WAIT'}},
    verifiedResearch:Array.from({length:3},(_,i)=>({topic:'Trend '+i,verifiedAt:'2026-12-03',summary:'x'.repeat(2100),
      keyPoints:['Measured observation'],sourceUrls:['https://example.com/'+i]})),
    localResearch:Array.from({length:3},(_,i)=>({topic:'Depth '+i,source:'paper',rule:'x'.repeat(680)})),
    githubReferences:Array.from({length:25},(_,i)=>({repo:'example/repo-'+i,url:'https://github.com/example/repo-'+i})),
    sameModeCases:{LONG:{cases:[{netR:1},{netR:-1}],overall:{n:2}}}};
  const plans={LONG:{px:100.01,stopPx:99.7,tp1R:100.32}};
  const result=prepareDecisionRequest({state:{coreMarketPacket,record:{contract:'SPARTACUS_COMMANDER_V1',
    symbol:'SOLUSDT',executablePlans:plans,evidence}},questions:{}});
  assert.equal(result.ok,true,result.diagnostics.blockReason);
  assert.equal(result.diagnostics.coreTruthProtected,true);
  assert.ok(result.diagnostics.trimStepsApplied.includes('COMMANDER_OPTIONAL_CONTEXT_FIT'));
  const entry=result.body.state.record;
  const sent=expandMarketPacket(entry.evidence);
  assert.deepEqual(entry.executablePlans,plans);
  assert.deepEqual(sent.binance,evidence.binance);
  assert.deepEqual(sent.office,evidence.office);
  assert.deepEqual(sent.agents,evidence.agents);
  assert.deepEqual(sent.sameModeCases.LONG.cases,evidence.sameModeCases.LONG.cases);
  assert.equal(sent.verifiedResearch.length,3);
  assert.deepEqual(sent.verifiedResearch[2].sourceUrls,evidence.verifiedResearch[2].sourceUrls);
  assert.equal(sent.githubReferences.length,25);
  const market=expandMarketPacket(result.body.state.coreMarketPacket);
  assert.deepEqual(market.levelMap,coreMarketPacket.levelMap);
  assert.deepEqual(market.higherContext['4h'].closedCandle,coreMarketPacket.higherContext['4h'].closedCandle);
  assert.deepEqual(market.higherContext['4h'].keyLevels,coreMarketPacket.higherContext['4h'].keyLevels);
  assert.equal(market.higherContext['4h'].patterns[0].neckline,99.5);
  assert.equal(market.global.btc.frames['15m'].ema20,100);
  assert.equal(market.global.btc.frames['4h'].trend,'UP');
  assert.equal(market.global.btc.frames['4h'].asOf,1796306399999);
});

test('SPARTACUS Commander sends both directions, market evidence and advisory sources to the real JEV adapter', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'sp-commander-wire-'));
  fs.mkdirSync(path.join(root,'config'));
  fs.writeFileSync(path.join(root,'config','jev.json'),'{"enabled":true}');
  let packet, decision = 'SHORT';
  const client = createJevClient({ root, apiKey:'sk-or-v1-' + 'x'.repeat(40), fetchImpl:async (_url, init)=>{
    packet=JSON.parse(init.body);
    return new Response(JSON.stringify({ answers: {
      decision:{choice:decision,confidence:0.72},
      p_1r_long:{probability:0.27}, p_1r_short:{probability:0.81},
      reason:{choice:'STRUCTURE'}
    } }));
  }});
  const input = {
    sym:'SOLUSDT',
    plans:[
      {side:'LONG',px:100.02,stopPx:99,targetPx:102.02,stopPct:0.0102},
      {side:'SHORT',px:100,stopPx:101,targetPx:98,stopPct:0.01}
    ],
    evidence:{chart:{formations:[{name:'retained structure'}]}, sameModeCases:{SHORT:{cases:[{netR:-1},{netR:1.4}]}},
      binance:{book:{bid:100,ask:100.02},derivatives:{oi:{current:10}},liquidations:{ws15m:null}},
      githubReferences:[{topic:'FVG',sourceUrls:['https://github.com/example/demo']}],
      agents:{goxel:{SHORT:{against:4}},committee:{SHORT:{majority:'REJECT'}}},
      office:{mode:'TEST',allowLong:true,allowShort:true,marginQuote:30,leverage:10,maxPositions:2,entryMode:'MARKET'}
    },
    coreMarketPacket:null
  };
  const result = await client.sovereignSpartacusCommander(input);
  assert.deepEqual(Object.keys(packet.questions.decision.criteria),['WAIT','LONG','SHORT']);
  assert.match(packet.questions.p_1r_short.instructions,/100.*99.*101/);
  assert.deepEqual(packet.state.record.evidence,input.evidence);
  assert.equal(result.side,'SHORT');
  assert.equal(result.decision,'APPROVE');
  assert.equal(result.p1R,0.81);
  assert.equal(result.reason,'STRUCTURE');
  assert.equal(result.entryTrace.status,'REPLIED');
  assert.equal(result.requestBytes,Buffer.byteLength(JSON.stringify(packet),'utf8'));
  decision='WAIT';
  assert.equal((await client.sovereignSpartacusCommander(input)).decision,'WAIT');
  assert.equal((await client.sovereignSpartacusCommander({...input,plans:[]})).decision,'WAIT');
  assert.deepEqual(Object.keys(packet.questions.decision.criteria),['WAIT']);
  decision='SHORT';
  const unauthorized = await client.sovereignSpartacusCommander({...input,plans:[input.plans[0]]});
  assert.equal(unauthorized.ok,false);
  assert.deepEqual(Object.keys(packet.questions.decision.criteria),['WAIT','LONG']);
});

test('SPARTACUS Commander reviews a chart without a legacy setup and only its selected direction reaches the protected order path', async (t) => {
  const now = Date.parse('2026-12-03T14:20:00+03:00');
  const candles = ms => Array.from({length:64},(_,i)=>{
    const openTime=Math.floor(now/ms)*ms-(64-i)*ms;
    return {openTime,closeTime:openTime+ms-1,open:100,high:100.22,low:99.78,close:100,
      volume:1000,quoteVolume:100000,takerBuyQuote:50000};
  });
  const frames={'5m':candles(300000),'15m':candles(900000),'1h':candles(3600000),'4h':candles(14400000)};
  const analyses=Object.fromEntries(Object.entries(frames).map(([tf,bars])=>[tf,engine.structure(bars,tf)]));
  const quote={bid:99.99,ask:100.01,bq:500,aq:500};

  for(const action of ['LONG','SHORT','WAIT','POLICY_CHANGED','POLICY_AFTER_QUOTE','MODE_AT_LEVERAGE',
    'MODE_AT_DISPATCH','LEVERAGE_REJECTED','UNSAFE_LEVERAGE','LIVE_MODE','LEGACY_MODE','PREFLIGHT_BLOCKED','WRONG_MARKET_SYMBOL']){
    await t.test(action,async()=>{
      const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-commander-scan-'));
      writeConfig(root, { geriCekilmeR: 0, commanderScan:action!=='LEGACY_MODE',test:true,live:true,committeeEnabled:true,entryMode:'MARKET',
        leverage:action==='UNSAFE_LEVERAGE'?50:10});
      fs.writeFileSync(path.join(root,'config','jev.json'),'{"enabled":true}');
      const legacy=evaluateCandidate({sym:'SOLUSDT',frames,cfg:readConfig(root),now,ticker:{lastPrice:100}});
      assert.equal(legacy.reason,'SPARTACUS_NO_SETUP');
      let wire, providerCalls=0, legacyCalls=0, buys=0, sells=0, stops=0, symbol, freshQuotes=0;
      let inTest=!['LIVE_MODE','LEGACY_MODE'].includes(action), leverageRequests=0;
      const orderAction=action==='UNSAFE_LEVERAGE'?'WAIT':action==='SHORT'||action==='WAIT'?action:'LONG';
      const client=createJevClient({
        root,clock:()=>now,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async (_url,init)=>{
          providerCalls++;
          wire=JSON.parse(init.body);
          symbol=wire.state.record.symbol;
          if(action==='POLICY_CHANGED')writeConfig(root, { geriCekilmeR: 0, commanderScan:false});
          return new Response(JSON.stringify({answers:{ decision:{choice:orderAction,confidence:0.80},
            p_1r_long:{probability:0.80},p_1r_short:{probability:0.81},reason:{choice:'STRUCTURE'} }}));
        }
      });
      const scanner=createSpartacus({
        root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,testMode:()=>inTest,armed:()=>true,
        credentials:()=>({apiKey:'TESTKEY',apiSecret:'TESTSECRET'}),
        fetchUniverse:async()=>['SOLUSDT','ETHUSDT'].map(symbol=>({symbol,quoteVolume:90e6})),
        fetchFrames:async()=>frames,
        fetchBook:async(_sym,opts)=>{
          if(opts?.fresh&&++freshQuotes===2&&action==='POLICY_AFTER_QUOTE')writeConfig(root, { geriCekilmeR: 0, commanderScan:false});
          return quote;
        },
        derivativesOf:async()=>({available:true,funding:{basisBps:7}}),
        microstructureOf:async (_sym,side)=>({available:true,l2DepthUsd:30000,side,cvdQuote120s:1200}),
        commanderTradeFlow:async(_sym,asOf)=>({available:true,source:'BINANCE_REST_AGGTRADES',asOf,lastTradeAt:asOf-100,
          windows:{'30s':{buyQuote:150,sellQuote:30,deltaQuote:120,trades:2},
            '120s':{buyQuote:150,sellQuote:630,deltaQuote:-480,trades:3}}}),
        liquidationsOf:async()=>({ws15m:{count:3}}),
        goxelCheck:async()=>({L:{against:4},S:{against:5}}),
        commanderMarket:async sym=>marketPacket({symbol:action==='WRONG_MARKET_SYMBOL'?'AVAXUSDT':sym,
          frames:analyses,livePrice:100,microstructure:{available:true,...quote}}),
        commanderResearch:async()=>({references:[{topic:'FVG',sourceUrls:['https://github.com/example/demo']}],
          githubRepos:[{repo:'example/demo',url:'https://github.com/example/demo'}]}),
        committeeVote:async()=>({majority:'WAIT',votes:[{vote:'WAIT',why:'observed'}]}),
        jevEntry:async()=>{legacyCalls++;return {ok:false};},
        jevCommander:action==='PREFLIGHT_BLOCKED'?async()=>({
          ok:false,called:false,reason:'JEV_CORE_CONTEXT_TOO_LARGE',requestBytes:50001,
          entryTrace:{status:'PREFLIGHT_BLOCKED',requestId:'fixture'}
        }):client.sovereignSpartacusCommander,
        transport:{
          async _fetchJson(_method,endpoint,{params={},validateSizing}={}){
            if(endpoint==='/fapi/v1/exchangeInfo')return {symbols:[{symbol:'SOLUSDT',filters:[
              {filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001'},
              {filterType:'PRICE_FILTER',tickSize:'0.01'},
              {filterType:'MIN_NOTIONAL',notional:'5'}
            ]}]};
            if(endpoint==='/fapi/v3/positionRisk')return [];
            if(endpoint==='/fapi/v1/leverage'){
              leverageRequests++;
              assert.equal(validateSizing().ok,true);
              if(action==='MODE_AT_LEVERAGE')inTest=false;
              if(action==='LEVERAGE_REJECTED')return {leverage:5};
              return {leverage:Number(params.leverage)};
            }
            if(endpoint==='/fapi/v1/order'){
              assert.equal(validateSizing().ok,true);
              if(action==='MODE_AT_DISPATCH'){
                inTest=false;
                assert.equal(validateSizing().ok,false);
                throw Object.assign(new Error('policy guard at dispatch'),{requestSent:false});
              }
              if(params.side==='BUY')buys++;
              if(params.side==='SELL')sells++;
              return {symbol:params.symbol,clientOrderId:params.newClientOrderId,status:'FILLED',
                executedQty:params.quantity,avgPrice:String(params.side==='BUY'?quote.ask:quote.bid)};
            }
            return {};
          },
          async placeRunnerStop(protective){
            assert.equal(protective.side,orderAction);
            stops++;
            return {ok:true,algoId:122};
          }
        }
      });
      assert.equal((await scanner.scanTick()).ok,true);
      assert.equal(legacyCalls,0);
      if(action==='WRONG_MARKET_SYMBOL'){
        assert.equal(providerCalls,0);
        assert.equal(buys+sells,0);
        assert.equal(scanner.status().telemetry.blocked.SPARTACUS_COMMANDER_CORE_NOT_CURRENT,2);
        return;
      }
      if(action==='PREFLIGHT_BLOCKED'){
        const state=scanner.status();
        assert.equal(state.jevLive.calls,0);
        assert.ok(state.telemetry.commanderPreflightBlocks>0);
        assert.match(state.jevLive.quote,/gönderim öncesi engellendi/);
        assert.equal(buys+sells,0);
        return;
      }
      if(action==='LEGACY_MODE'){
        assert.equal(providerCalls,0);
        assert.equal(leverageRequests,0);
        return;
      }
      if(action==='UNSAFE_LEVERAGE'){
        // R2544.308 C: kaldirac stopa guvenli degilse sunulabilir plan yok; JEV'e yalniz WAIT menusuyle gidilmez.
        assert.equal(providerCalls,0);
        assert.equal(buys+sells+stops,0);
        assert.equal(leverageRequests,0);
        assert.ok(scanner.status().telemetry.planYokAtlanan>=1);
        return;
      }
      assert.equal(providerCalls,1);
      assert.equal(symbol,'SOLUSDT');
      assert.ok(wire.state.coreMarketPacket.coreFrames['15m'].available);
      const evidence=wire.state.record.evidence;
      assert.deepEqual(evidence.strategies,[]);
      assert.equal(evidence.binance.derivatives.funding.basisBps,7);
      assert.equal(evidence.binance.orderFlow.SHORT.side,'SHORT');
      assert.equal(evidence.binance.takerFlow.windows['30s'].deltaQuote,120);
      assert.equal(evidence.binance.takerFlow.windows['120s'].deltaQuote,-480);
      assert.equal(evidence.chartNow.closed15m.close,100);
      assert.equal(evidence.binance.liquidations.ws15m.count,3);
      assert.equal(evidence.agents.committee.majority,'WAIT');
      assert.equal(evidence.agents.goxel.LONG.against,4);
      assert.equal(evidence.githubReferences[0].repo,'example/demo');
      assert.equal(evidence.verifiedResearch[0].topic,'FVG');
      assert.equal(evidence.office.entryMode,'MARKET');
      assert.equal(buys,['LONG','LIVE_MODE'].includes(action)?1:0);
      assert.equal(sells,action==='SHORT'?1:0);
      assert.equal(stops,['LONG','SHORT','LIVE_MODE'].includes(action)?1:0);
      if(action==='LEVERAGE_REJECTED'){
        assert.equal(leverageRequests,1);
        assert.equal(scanner.status().telemetry.blocked.SPARTACUS_LEVERAGE_REJECTED,1);
      }
      if(action==='WAIT'){
        assert.equal(scanner.status().jevLive.lastVerdict.decision,'WAIT');
        await scanner.scanTick();
        assert.equal(providerCalls,2);
        assert.equal(symbol,'ETHUSDT');
        await scanner.scanTick();
        assert.equal(providerCalls,2,'a symbol gets one decision per closed 15m candle');
      }
      if(action.startsWith('POLICY_')||action.startsWith('MODE_AT_')){
        assert.equal(scanner.status().telemetry.blocked.SPARTACUS_COMMANDER_POLICY_CHANGED,1);
      }
    });
  }
});
