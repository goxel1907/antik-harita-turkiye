'use strict';

// Descriptive exchange and candle facts. None of these observations is a gate.
function instrumentEvidence(info,symbol,asOf,now){
  const same=info?.symbol===symbol,text=v=>typeof v==='string'&&v.trim()?v:null;
  const timeOk=Number.isFinite(asOf)&&Number.isFinite(now)&&asOf<=now;
  const contractType=same?text(info.contractType):null;
  const underlyingType=same?text(info.underlyingType):null;
  const classified=!!(contractType&&underlyingType);
  return {available:same&&classified&&timeOk,source:'BINANCE_EXCHANGE_INFO',symbol,
    asOf:Number.isFinite(asOf)?asOf:null,ageMs:timeOk?now-asOf:null,
    contractType,underlyingType,underlyingSubType:same&&Array.isArray(info.underlyingSubType)?info.underlyingSubType.filter(v=>typeof v==='string'):[],
    baseAsset:same?text(info.baseAsset):null,quoteAsset:same?text(info.quoteAsset):null,marginAsset:same?text(info.marginAsset):null,
    status:same?text(info.status):null,
    ...(!same?{reason:'SYMBOL_METADATA_UNAVAILABLE'}:!classified?{reason:'INSTRUMENT_CLASS_UNKNOWN'}:!timeOk?{reason:'METADATA_TIME_INVALID'}:{})};
}

function benchmarkComparison(context,now){
  const frames={};
  for(const [tf,ms] of [['5m',300000],['15m',900000]]){
    const end=Math.floor(now/ms)*ms-1,start=end-ms+1;
    const asset=context?.coreFrames?.[tf],btc=context?.global?.btc?.frames?.[tf];
    const valid=f=>f?.available===true&&f.fresh!==false&&f.asOf===end&&
      f.closedCandle?.closeTime===end&&f.closedCandle?.openTime===start&&
      Number.isFinite(f.closedCandle.open)&&f.closedCandle.open>0&&Number.isFinite(f.closedCandle.close)&&f.closedCandle.close>0;
    if(!valid(asset)||!valid(btc)){
      frames[tf]={available:false,reason:'ALIGNED_CURRENT_CLOSED_CANDLES_UNAVAILABLE'};continue;
    }
    const ret=f=>(f.closedCandle.close/f.closedCandle.open-1)*100;
    const rounded=v=>Number(v.toFixed(10));
    frames[tf]={available:true,openTime:start,closeTime:end,assetReturnPct:rounded(ret(asset)),
      btcReturnPct:rounded(ret(btc)),excessReturnPp:rounded(ret(asset)-ret(btc))};
  }
  return {source:'SUPPLIED_CLOSED_CANDLES',computedAt:now,benchmark:'BTCUSDT',
    metric:'SAME_CANDLE_RETURN_DIFFERENCE_PP',frames};
}
module.exports={instrumentEvidence,benchmarkComparison};
