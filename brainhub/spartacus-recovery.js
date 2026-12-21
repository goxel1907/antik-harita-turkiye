'use strict';
// Public, additive snapshots only. No exchange credentials, orders, polling loop or retries.
function createRecovery(request=globalThis.fetch,clock=Date.now){
  const next=new Map();
  let globalAt=0;
  return async function recover(symbol,{depth,oi}){
    const start=clock();
    if(!/^[A-Z0-9]{2,25}USDT$/.test(symbol)||start<globalAt)return null;
    const signal=AbortSignal.timeout(190);
    const read=async (kind,path,ms,parse)=>{
      const key=symbol+':'+kind;
      if(start<(next.get(key)||0))return null;
      next.set(key,start+ms);
      globalAt=start+1500;
      try{
        const res=await request('https://fapi.binance.com/'+path,{signal,redirect:'error'});
        if(res.status===429||res.status===418){
          const seconds=Number(res.headers?.get?.('retry-after'));
          globalAt=Math.max(globalAt,clock()+Math.max(60,Number.isFinite(seconds)?seconds:0,res.status===418?600:0)*1000);
        }
        if(!res.ok)return null;
        const r=await res.json(),at=clock();
        if(signal.aborted||at<start||at-start>190)return null;
        return parse(r,at);
      }catch{return null;}
    };
    const [book,sample]=await Promise.all([
      depth?read('depth','fapi/v1/depth?symbol='+symbol+'&limit=5',12000,(b,at)=>{
        if(!Number.isSafeInteger(b.E)||at<b.E||at-b.E>1000)return null;
        function levels(arr,d){
          if(!Array.isArray(arr)||arr.length!==5)return null;
          let sum=0,last;
          for(const [x,y] of arr){
            const p=Number(x),q=Number(y);
            if(!(p>0&&q>0&&Number.isFinite(p*q))||(last!=null&&(p-last)*d<=0))return null;
            last=p;sum+=p*q;
          }
          return Math.round(sum);
        }
        const bids=levels(b.bids,-1),asks=levels(b.asks,1);
        if(!bids||!asks||+b.bids[0][0]>=+b.asks[0][0])return null;
        return {symbol,bid:+b.bids[0][0],ask:+b.asks[0][0],bidUsd5:bids,askUsd5:asks,at:b.E,fetchedAt:at};
      }):null,
      oi?read('oi','futures/data/openInterestHist?symbol='+symbol+'&period=5m&limit=2',60000,([a,b],at)=>{
        if(a?.symbol!==symbol||b?.symbol!==symbol||!Number.isSafeInteger(b.timestamp)||b.timestamp-a.timestamp!==300000||
          b.timestamp>at||at-b.timestamp>600000||!(+a.sumOpenInterest>0&&+b.sumOpenInterest>0))return null;
        const delta5mPct=(+b.sumOpenInterest/+a.sumOpenInterest-1)*100;
        return Number.isFinite(delta5mPct)?{symbol,sampleAt:b.timestamp,fetchedAt:at,delta5mPct:+delta5mPct.toFixed(6),source:'FUTURES_PUBLIC_5M'}:null;
      }):null
    ]);
    return {book,oi:sample};
  };
}
module.exports={createRecovery};
