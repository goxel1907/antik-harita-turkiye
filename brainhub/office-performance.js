'use strict';
const { executionTelemetry } = require('./execution-telemetry');
const {exitCorrectionFor,externalActorClose}=require('./close-exit-evidence');
const RELEASE='R2542_JEV_TRADER_OFFICE';
const num=v=>v===null||v===undefined||v===''?null:(Number.isFinite(Number(v))?Number(v):null);
// Old live-ledger rows had no eventId. A backfill can refer to the same entry a
// few milliseconds earlier. Match its full entry identity, never symbol alone.
function sameEntry(a,b){
 const at=Date.parse(a.openedAt||''),bt=Date.parse(b.openedAt||'');
 return !!a.symbol&&a.symbol===b.symbol&&!!a.side&&a.side===b.side&&
   Number.isFinite(at)&&Number.isFinite(bt)&&Math.abs(at-bt)<=1000&&
   num(a.entryPrice)!==null&&num(a.entryPrice)===num(b.entryPrice)&&
   num(a.quantity)!==null&&num(a.quantity)===num(b.quantity);
}
function reconcileCloses(rows){
 const direct=rows.filter(x=>!x.backfilled),seen=new Map(),trades=[],excluded=[];
 for(const row of [...direct,...rows.filter(x=>x.backfilled)]){
   const original=(row.eventId&&seen.get(row.eventId))||
     (row.backfilled&&direct.find(x=>sameEntry(x,row)));
   if(original){excluded.push({id:row.id,symbol:row.symbol,openedAt:row.openedAt,canonicalId:original.id,reason:row.eventId===original.eventId?'DUPLICATE_EVENT_ID':'BACKFILL_OF_EXISTING_ENTRY'});continue;}
   trades.push(row);if(row.eventId)seen.set(row.eventId,row);
 }
 return {trades,excluded};
}
function enrichCloses(rows,records=[]){
 const entries=records.filter(x=>x.kind==='LIVE_EXECUTION'&&x.payload?.result?.orderPlaced===true);
 const exits=records.filter(x=>x.kind==='JEV_POSITION_EXECUTION'&&x.payload?.result?.orderPlaced===true&&Number(x.payload?.result?.executedQty)>0);
 // R2544.145 (10.11: the core stalled ~1.3 s on every positions read - Office 'PC durumu okunamadı', ECONNRESET, timeouts): the
 // exit evidence was searched in ALL ledger rows (126 543, mostly office events) once per close (460). exitCorrectionFor keeps only
 // CLOSE_EXIT_EVIDENCE rows itself, so they are picked once here; the result is the same.
 const evidence=records.filter(x=>x.kind==='CLOSE_EXIT_EVIDENCE');
 return rows.map(raw=>{
   const row={...raw}, at=Date.parse(row.openedAt||''), end=Date.parse(row.closedAt||'');
   const correction=exitCorrectionFor(row,evidence);
   if(correction&&['EXTERNAL_CLOSE','OTHER_CLOSE','UNKNOWN_CLOSE','JEV_PARTIAL_THEN_EXTERNAL_CLOSE'].includes(row.exitType)){
     row.exitEvidence=correction;row.rawExitType=raw.exitType;row.exitType=correction.confirmed?correction.exitType:'UNKNOWN_CLOSE';
     // R43: money stays in every report; only strategy learning skips a close sent by someone else.
     if(externalActorClose(correction)){row.exitType='EXTERNAL_ACTOR_CLOSE';row.learningAuthority='EXCLUDED_EXTERNAL_ACTOR';}
     if(row.outcomePath)row.outcomePath={...row.outcomePath,exitType:row.exitType};
   }
   const matches=entries.filter(e=>e.symbol===row.symbol&&e.payload.result.side===row.side&&(row.eventId?e.payload.eventId===row.eventId:Number.isFinite(at)&&Math.abs(Number(e.ts)-at)<=2000));
   if(matches.length!==1||!Number.isFinite(end))return row;
   const e=matches[0],p=e.payload,r=p.result;
   // CLAUDE_R2543: motor artık ilk miktarı kendisi yazıyor (initialQuantity + riskBasis). Varsa ona güven,
   // yoksa giriş journalinden kurtar. Ham satır reportingSource altında korunur.
   const engineInitialQty=num(row.initialQuantity);
   const engineBasisOk=typeof row.riskBasis==='string'&&!/QUANTITY_UNAVAILABLE|REMAINING_FALLBACK/.test(row.riskBasis);
   const entryQty=(engineInitialQty!==null&&engineInitialQty>0&&engineBasisOk)?engineInitialQty:num(r.executedQty),entry=num(row.entryPrice),stop=num(p.riskGate?.structuralStop?.stopPrice??p.plan?.stopPrice);
   row.reportingSource={entryJournalId:e.id,rawExitType:row.exitType,rawQuantity:row.quantity,rawRiskQuote:row.riskQuote};
   if(entryQty>0&&entry!==null&&stop!==null){
     row.quantity=entryQty;row.notional=entry!==null?entry*entryQty:null;
     row.riskQuote=entry!==null&&stop!==null?Math.abs(entry-stop)*entryQty:null;
     row.rMultiple=num(row.netPnl)!==null&&row.riskQuote>0?Number(row.netPnl)/row.riskQuote:null;
     row.outcomePct=num(row.netPnl)!==null&&row.notional>0?Number(row.netPnl)/row.notional*100:null;
     row.reportingSource.quantityRecovered=true;row.reportingSource.riskBasis='ORIGINAL_ENTRY_QUOTE_AND_STOP_NOT_FILL_VWAP';
   }
   const next=entries.filter(x=>x.symbol===row.symbol&&Number(x.ts)>Number(e.ts)).sort((a,b)=>a.ts-b.ts)[0];
   const upper=Math.min(end,next?Number(next.ts)-1:end);
   const lineage=exits.filter(x=>x.symbol===row.symbol&&x.payload.result.side===row.side&&Number(x.ts)>=Number(e.ts)&&Number(x.ts)<=upper);
   const full=lineage.filter(x=>x.payload.action==='EXIT_NOW'&&x.payload.result.fullyClosed===true&&x.payload.result.reduceOnly===true).at(-1);
   const partial=lineage.filter(x=>x.payload.action==='PARTIAL_TAKE_PROFIT');
   if(full&&!correction?.confirmed){row.exitType='JEV_EXIT_NOW';row.reportingSource.exitJournalId=full.id;}
   if(partial.length){row.partialExitType='JEV_PARTIAL_TAKE_PROFIT';row.reportingSource.partialExitJournalIds=partial.map(x=>x.id);}
   return row;
 });
}
const isTestRow=x=>x?.tradingMode==='TEST';
function laneOf(x={}){const raw=x.tradeLaneName||x.lane||x.entryContext?.lane||x.tradeLane?.name||x.tradeLane||x.jevLaneFocus;return ({SCALP_MOMENTUM:'5M_SCALP',MAIN_15M:'15M_TRADE'})[raw]||(['5M_SCALP','15M_TRADE','BURST_SCALP','TOP3_HUNTER','ZIRVE5'].includes(raw)?raw:'UNSPECIFIED');}
function summary(rows,open=[]){
 const xs=rows.filter(x=>num(x.netPnl)!==null), rs=xs.map(x=>num(x.rMultiple)).filter(x=>x!==null).sort((a,b)=>a-b);
 const wins=xs.filter(x=>num(x.netPnl)>0).length,losses=xs.filter(x=>num(x.netPnl)<0).length;
 return {closed:xs.length,wins,losses,flats:xs.length-wins-losses,winRatePct:xs.length?100*wins/xs.length:null,netPnl:xs.reduce((s,x)=>s+num(x.netPnl),0),rSamples:rs.length,avgR:rs.length?rs.reduce((a,b)=>a+b,0)/rs.length:null,medianR:rs.length?(rs[Math.floor((rs.length-1)/2)]+rs[Math.floor(rs.length/2)])/2:null,open:open.length,openPnl:open.reduce((s,x)=>s+(num(x.unrealizedPnl)||0),0)};
}
function decisions(events){
 const a=events.filter(x=>x.kind==='ANALYSIS'&&!x.analysisSkipped), final=a.filter(x=>x.jevCalled), unique=stage=>new Set(events.filter(x=>x.stage===stage).map(x=>x.decisionId||x.id)).size;
 const distribution=(xs,key)=>xs.reduce((out,x)=>{const k=x[key]||'UNSPECIFIED';out[k]=(out[k]||0)+1;return out;},{});
 const approved=unique('APPROVED'), intentBuilt=unique('INTENT_BUILT'), safetyPassed=unique('HARD_SAFETY_READY'),orders=unique('ORDER_PLACED');
 const blocked=events.filter(x=>x.stage==='HARD_BLOCK'||x.kind==='TICK_RESULT'&&x.execution==='LEADER_AUTO_BLOCKED');
 const reasons={}; const seen=new Set();for(const e of blocked)for(const reason of e.reasons||[e.reason||'UNSPECIFIED']){const key=(e.decisionId||e.id)+':'+reason;if(!seen.has(key)){seen.add(key);reasons[reason]=(reasons[reason]||0)+1;}}
 const symbols=new Set(a.map(x=>x.symbol));
 return {analyses:a.length,pass1:a.filter(x=>x.jevPass1Called).length,pass2:final.length,long:final.filter(x=>x.jevFinalAction==='LONG').length,short:final.filter(x=>x.jevFinalAction==='SHORT').length,wait:final.filter(x=>x.jevFinalAction==='WAIT').length,marketNow:final.filter(x=>x.jevEntryTiming==='MARKET_NOW'&&x.jevFinalAction!=='WAIT').length,timing:distribution(final,'jevEntryTiming'),waitReasons:distribution(final.filter(x=>x.jevEntryTiming!=='MARKET_NOW'),'jevWaitReason'),approved,intentBuilt,safetyPassed,orders,hardBlocked:unique('HARD_BLOCK'),execution:executionTelemetry(events),blockedReasons:reasons,decisionToIntentPct:approved?100*intentBuilt/approved:null,intentToSafetyPct:intentBuilt?100*safetyPassed/intentBuilt:null,decisionToSafetyPct:approved?100*safetyPassed/approved:null,safetyToOrderPct:safetyPassed?100*orders/safetyPassed:null,decisionToOrderPct:approved?100*orders/approved:null,uniqueCoverage:symbols.size,reanalysisRatePct:a.length?100*(a.length-symbols.size)/a.length:null,materialChanges:distribution(a,'materialChangeReason'),dedupeSkipped:events.filter(x=>x.kind==='DEDUPE').length};
}
// R2544.354: her ekran yenilemesi 216 bin olayı baştan geçirip çekirdeği ~0,6 sn donduruyordu (Hilal'in kararı da bekliyordu).
// Olaylar bir kez gruplanır; yeni olay yalnız kendi grubunun özetini tazeler. Sonuç eski hesapla aynıdır.
const surumu=x=>x.releaseContract||x.entryContext?.releaseContract||'LEGACY';
function createEventIndex(){
 const hepsi=[],grup=new Map(),surumler=new Map();let sira=0;
 const bos=()=>({olay:[],ozet:null});
 const yerlestir=(a,x)=>{let l=0,r=a.length;while(l<r){const m=(l+r)>>1;if(a[m].ts>=x.ts)l=m+1;else r=m;}if(l===a.length)a.push(x);else a.splice(l,0,x);};
 function add(rows){
   // rows: defter sırası (eskiden yeniye); ilk yüklemede tek sıralama yeter
   const yeni=rows.map(x=>({...x.payload,id:x.id,ts:x.ts})),toplu=yeni.length>2000,degisen=new Set();
   for(const x of yeni){
     const test=isTestRow(x),v=surumu(x),k=(test?'T|':'R|'+v+'|')+laneOf(x);sira++;
     if(!test){const e=surumler.get(v);if(!e||x.ts>e.ts)surumler.set(v,{ts:x.ts,sira});}
     let g=grup.get(k);if(!g)grup.set(k,g=bos());g.ozet=null;
     if(toplu){hepsi.push(x);g.olay.push(x);degisen.add(g);}else{yerlestir(hepsi,x);yerlestir(g.olay,x);}
   }
   if(toplu){const s=(a,b)=>b.ts-a.ts;hepsi.sort(s);for(const g of degisen)g.olay.sort(s);}
 }
 const ozet=k=>{const g=grup.get(k);if(!g)return decisions([]);return g.ozet||(g.ozet=decisions(g.olay));};
 return {add,count:()=>hepsi.length,
   recent:since=>{const out=[];for(const x of hepsi){if(!(x.ts>=since))break;out.push(x);}return out;},
   versions:()=>[...surumler].sort((a,b)=>b[1].ts-a[1].ts||a[1].sira-b[1].sira).map(x=>x[0]),
   hasTest:()=>[...grup.keys()].some(k=>k.startsWith('T|')),
   real:(v,desk)=>ozet('R|'+v+'|'+desk),test:desk=>ozet('T|'+desk)};
}
function performanceReport(records=[],open=[],now=Date.now(),index=null){
 if(!index){index=createEventIndex();index.add(records.filter(x=>x.kind==='R2542_OFFICE_EVENT').sort((a,b)=>a.ts-b.ts));}
 const closed=records.filter(x=>x.kind==='POSITION_CLOSED').map(x=>({...x.payload,id:x.id,ts:x.ts,symbol:x.symbol}));
 const version=surumu;
 const {trades:canonical,excluded}=reconcileCloses(enrichCloses(closed,records));
 // R2544.51: TEST (paper) rows never enter the real-money totals, versions or desk cohorts; they get their own section
 // and a 'TEST' cohort per desk. The decision funnel keeps both (it counts decisions, not money).
 const trades=canonical.filter(x=>!isTestRow(x)),testTrades=canonical.filter(isTestRow);
 const realOpen=open.filter(x=>!isTestRow(x)),testOpen=open.filter(isTestRow);
 const versions=[...new Set([RELEASE,...trades.map(version),...index.versions()])];
 const make=(name,karar,ts,os,complete)=>({name,telemetryAvailable:complete,...karar,...summary(ts,os)});
 const recentEvents=index.recent(now-3600000),recentTrades=trades.filter(x=>Date.parse(x.closedAt||'')>=now-3600000);
 const DESKS=['5M_SCALP','15M_TRADE','BURST_SCALP','TOP3_HUNTER','ZIRVE5','UNSPECIFIED'];
 const testCohort=desk=>({...make('TEST (sanal)',index.test(desk),testTrades.filter(x=>laneOf(x)===desk),testOpen.filter(x=>laneOf(x)===desk),true),version:'TEST',tradingMode:'TEST'});
 const hasTest=testTrades.length>0||testOpen.length>0||index.hasTest();
 return {source:'SQLITE_JOURNAL_ALL_ROWS',generatedAt:now,reconciliation:{rawClosedRows:closed.length,canonicalClosedRows:canonical.length,testClosedRows:testTrades.length,excluded},historyNote:'Karar telemetrisi bu güncellemeden itibaren kalıcıdır; eski eksik olaylar yeniden üretilmez.',funnel:decisions(recentEvents),total:summary(trades,realOpen),
   testMode:{total:summary(testTrades,testOpen),desks:DESKS.map(desk=>({desk,...summary(testTrades.filter(x=>laneOf(x)===desk),testOpen.filter(x=>laneOf(x)===desk))}))},
   versions:versions.map(v=>({version:v,...summary(trades.filter(x=>version(x)===v),realOpen.filter(x=>version(x)===v))})),desks:DESKS.map(desk=>({desk,recent:make('Son 60 dk',decisions(recentEvents.filter(x=>laneOf(x)===desk)),recentTrades.filter(x=>laneOf(x)===desk),realOpen.filter(x=>laneOf(x)===desk),true),cohorts:[...versions.map(v=>({...make(v,index.real(v,desk),trades.filter(x=>version(x)===v&&laneOf(x)===desk),realOpen.filter(x=>version(x)===v&&laneOf(x)===desk),v===RELEASE),version:v})),...(hasTest?[testCohort(desk)]:[])]}))};
}
module.exports={createEventIndex,enrichCloses,RELEASE,laneOf,isTestRow,summary,decisions,performanceReport,sameEntry,reconcileCloses};
