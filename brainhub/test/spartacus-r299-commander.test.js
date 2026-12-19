'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { expectedFrameClose } = require('../spartacus');

function makeBars(now, tfMs, count, basePx = 100, step = 0.04, amp = 0.22) {
  const closedEnd = expectedFrameClose(
    tfMs === 60000 ? '1m' : tfMs === 180000 ? '3m' : tfMs === 300000 ? '5m' : tfMs === 900000 ? '15m' : tfMs === 3600000 ? '1h' : '4h',
    now
  );
  const lastOpen = closedEnd - tfMs + 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const openTime = lastOpen - (count - 1 - i) * tfMs;
    const closeTime = openTime + tfMs - 1;
    const c = Number((basePx + (i - count / 2) * step).toFixed(4));
    const o = Number((c - step * 0.4).toFixed(4));
    const h = Number((Math.max(o, c) + amp).toFixed(4));
    const l = Number((Math.min(o, c) - amp).toFixed(4));
    out.push({ openTime, closeTime, open: o, high: h, low: l, close: c, volume: 2500, quoteVolume: 250000, takerBuyQuote: 155000 });
  }
  return out;
}


const { shortFramePacket, arenaReviewSignal } = require('../spartacus');
const time = Date.parse('2026-12-13T07:06:30Z');
function fixture() {
  const f={observations:{}};
  for(const [tf,ms] of Object.entries({'1m':60000,'3m':180000,'5m':300000,'15m':900000})){
    f[tf]=makeBars(time,ms,72,100,0.003,0.2);
    f.observations[tf]={observedAt:time-70,requestAt:time-260};
  }
  return f;
}
test('R299 refreshes both timing frames and never relabels an old, future or pre-close sample',()=>{
  const f=fixture();
  for(const tf of ['1m','3m']){
    const x=shortFramePacket(f,tf,time);
    assert.equal(x.fresh,true);assert.equal(x.asOf,expectedFrameClose(tf,time));
    assert.equal(x.close,f[tf].at(-1).close);assert.equal(x.ageMs,70);
    assert.equal(shortFramePacket(f,tf,time+180000).available,false);
    const g=fixture();g.observations[tf].requestAt=x.asOf-1;
    assert.equal(shortFramePacket(g,tf,time).available,false);
    g.observations[tf].observedAt=time+1;
    assert.equal(shortFramePacket(g,tf,time).available,false);
    const b=fixture();b[tf].at(-1).close=NaN;
    assert.equal(shortFramePacket(b,tf,time).available,false);
  }
});
test('R299 independent sides, no invented opposite trigger or disabled side',()=>{
  const {buildTop3ArenaPlans,DEFAULT_CFG,normalizeConfig}=require('../spartacus');
  for(const side of ['LONG','SHORT']){
    const arenaSignal={triggered:true,side,agent:'TOP3_PULLBACK_CONTINUATION',trigger:'PULLBACK_'+side};
    const opts={sym:'AAAUSDT',frames:fixture(),book:{bid:99.99,ask:100.01},cfg:normalizeConfig({...DEFAULT_CFG,longEnabled:true,shortEnabled:true}),now:time,arenaSignal};
    const plans=buildTop3ArenaPlans(opts);
    assert.deepEqual(plans.map(x=>x.side).sort(),['LONG','SHORT']);
    assert.equal(plans.find(x=>x.side!==side).top3Trigger,null);
    assert.equal(plans.find(x=>x.side===side).top3Trigger,arenaSignal.trigger);
    for(const p of plans)assert.ok(p.side==='LONG'?p.stopPx<p.px&&p.targetPx>p.px:p.stopPx>p.px&&p.targetPx<p.px);
    opts.cfg.shortEnabled=false;
    assert.deepEqual(buildTop3ArenaPlans(opts).map(x=>x.side),['LONG']);
  }
});
test('R299 stale or changed radar cannot silently pass as fresh with original trigger',()=>{
 const sig={sym:'AAAUSDT',at:time-16000,agent:'A',side:'LONG',triggered:true,trigger:'L',score:90};
 assert.equal(arenaReviewSignal(sig,null,time),null);
 assert.equal(arenaReviewSignal(sig,{...sig,at:time,side:'SHORT'},time),null);
 assert.equal(arenaReviewSignal(sig,{...sig,at:time,sym:'BBBUSDT'},time),null);
 assert.equal(arenaReviewSignal(sig,{...sig,at:time,triggered:false},time),null);
 assert.equal(arenaReviewSignal(sig,{...sig,at:time,score:89},time).score,89);
});

test('R299 commander caps advisory wait and never invents votes on timeout',async()=>{
  const code = require('node:fs').readFileSync(require.resolve('../server.js'),'utf8');
  const part = code.slice(code.indexOf('async function spartacusCommitteeVote('),code.indexOf('function spartacusCommitteeStatus('));
  const budgets = [];
  const poll = async p=>{
    budgets.push(p.callTimeoutMs);
    if (budgets.length!==1) return {votes:[]};
    return {votes:[{ok:false},{ok:true,member:'demo',vote:p.parse('{"vote":"SHORT","why":"flow"}')}]};
  };
  const ask = require('node:vm').runInNewContext('('+part.trim()+')',{deskCommittee:{poll},require:name=>{assert.equal(name,'./spartacus');return require('../spartacus')}});
  const req={sym:'DEMOUSDT',cand:{side:'BOTH'},reviewPlans:[{side:'LONG'},{side:'SHORT'}]};
  const r=await ask(req);
  assert.equal(r.voters,1);assert.equal(r.counts.SHORT,1);
  assert.equal(r.authority,'EVIDENCE_ONLY');
  assert.equal(await ask(req),null);
  assert.equal(await ask({...req,reviewPlans:null}),null);
  assert.deepEqual(budgets,[4500,4500,15000]);
});
