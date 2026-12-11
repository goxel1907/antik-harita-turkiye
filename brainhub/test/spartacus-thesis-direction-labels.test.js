'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {computeThesisGuard}=require('../spartacus');
const entryAt=1797001646936,entryClose=1797001199999,nextClose=1797002099999;
const lot=side=>({side,setup:'JEV_COMMANDER_15M',slPct:.01,curPct:-.0049,bestPct:.0013,openedAt:entryAt,priceAt:entryAt+700000,entryContext:{closed15m:{at:entryClose},trends:{'15m':'MIXED'}}});
for(const [side,opposing,supporting] of [['LONG','DOWN','UP'],['SHORT','UP','DOWN']])for(const kind of ['BOS','CHOCH']){
 test(`${side} recognizes ${kind}_${opposing} from the chart engine on a newly closed candle`,()=>{
  const chart={m15Trend:'MIXED',m15Bos:kind+'_'+opposing,m15Closed:{at:nextClose}};
  const result=computeThesisGuard(lot(side),chart);
  assert.equal(result.closed15mBrokeAgainst,true);assert.equal(result.barrierHoldRecommended,false);
  assert.equal(computeThesisGuard(lot(side),{...chart,m15Bos:kind+'_'+supporting}).closed15mBrokeAgainst,false);
  assert.equal(computeThesisGuard(lot(side),{...chart,m15Closed:{at:entryClose}}).closed15mBrokeAgainst,false);
 });
}
test('opposing swing event is recognized even without a trend label change or after a recent entry',()=>{
 const l={...lot('LONG'),priceAt:entryAt+100000};
 const r=computeThesisGuard(l,{m15Trend:'MIXED',m15Closed:{at:nextClose},levels:{swingStructure:{event:'CHOCH_DOWN'}}});
 assert.equal(r.closed15mBrokeAgainst,true);assert.equal(r.barrierHoldRecommended,false);
});
