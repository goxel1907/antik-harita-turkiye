'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createJevClient}=require('../jev-decision');
const fake='sk-or-v1-unit-test-fake-000000000';
function make(data,code=200,opt={},conf={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r335-budget-'));
 fs.mkdirSync(path.join(root,'config'));fs.mkdirSync(path.join(root,'data'));
 fs.writeFileSync(path.join(root,'config','jev.json'),JSON.stringify({enabled:true,dailyCapUsd:100,...conf}));
 const urls=[];
 const args={root,apiKey:fake,fetchImpl:async(url,opts)=>{
  urls.push(url);const key=url.endsWith('/key');
  const status=key?200:code,body=key?{data:{limit_remaining:19.6964,usage_daily:2.42746}}:data;
  return {status,ok:status===200,text:async()=>JSON.stringify(body),json:async()=>body};
 },...opt};
 return {root,c:createJevClient(args),urls,args};
}
const html=fs.readFileSync(path.join(__dirname,'../office-dashboard/public/office.html'),'utf8');
function office(billing,budget={},now=Date.now()){
 const start=html.indexOf('function jevFinanceView(');
 a.ok(start>0);
 return Function('return '+html.slice(start,html.indexOf('function renderSpartacus(',start)))()(
  {status:{data:{openRouterBilling:billing}},jevBudget:{data:budget}},now);
}
test('R335 signed wallet is independent of inference limit and internal cap',async()=>{
 const {c,urls}=make({data:{total_credits:80.1,total_usage:80.3}});
 const b=await c.billingStatus();a.equal(urls[1],'https://openrouter.ai/api/v1/credits');
 a.equal(b.accountCredits.remainingCredits,-.2);a.equal(b.accountCredits.managementConfigured,false);
 a.equal(c.budgetStatus().remainingUsd,100);
 a.match(office(b,{remainingUsd:97.57,spentUsd:2.42746,calls:713}),/-0,20/);
 await c.billingStatus();a.equal(urls.length,2);
 c.setCredentials({apiKey:''});a.equal(c.billingSnapshot().accountCredits.available,false);
});
test('R335 no fabricated balance on 403, null or bad data; no credential disclosure',async()=>{
 for(const [data,code] of [[{error:{message:fake}},403],[{data:{total_credits:null,total_usage:1}},200],[{data:{total_credits:42,total_usage:''}},200]]){
  const {c}=make(data,code);const b=await c.billingStatus();
  a.equal(b.accountCredits.available,false);a.ok(!JSON.stringify(b).includes(fake));
  const ui=office(b,{provider:{noCredit:true,failing:true},remainingUsd:97.57});
  a.match(ui,/402/);a.doesNotMatch(ui,/19,70|Bakiye[^<]*<b>97/);
 }
});
test('R335 no inference credential to custom credits URL',async()=>{
 const {c,urls}=make({},200,{}, {creditsUrl:'https://example.test/credits'});
 await c.billingStatus();a.equal(urls.length,1);
});
test('R335 old credit sample and 402 cannot show spendable credit',()=>{
 const b={checkedAt:new Date(100000).toISOString(),accountCredits:{available:true,remainingCredits:10}};
 a.match(office(b,{},500000),/güncel değil/);
 a.match(office(b,{provider:{noCredit:true,failing:true}},101000),/402/);
 a.doesNotMatch(office(b,{provider:{noCredit:true,failing:true}},101000),/10,00/);
});
test('R335 402 counted without cost or second bill, missing history stays unclassified',async()=>{
 const {c,root}=make({},402);
 const day=c.budgetStatus().day;
 fs.writeFileSync(path.join(root,'data','jev-usage.json'),JSON.stringify({day,spentUsd:2.42746,calls:713}));
 await c.probe();await c.probe();const b=c.budgetStatus();
 a.equal(b.calls,714);a.ok(Math.abs(b.spentUsd-2.42746)<1e-8);a.equal(b.costBreakdown.creditErrors,1);
 a.match(office(null,b),/713/);
});
test('R335 provider cost, fallback estimates and UTC rollover remain distinct',async()=>{
 let now=Date.UTC(2026,11,19,23),body={usage:{cost:0.0032}};
 const {c,args}=make(body,200,{clock:()=>now});
 await c.probe();body.usage={input_tokens:1000};await c.probe();
 const b=createJevClient(args).budgetStatus();
 a.equal(b.costBreakdown.reportedUsd,.0032);a.equal(b.costBreakdown.estimatedCalls,1);
 a.equal(b.costBreakdown.other.calls,2);a.ok(Math.abs(b.spentUsd-.003242)<1e-8);
 now+=3600001;a.equal(c.budgetStatus().spentUsd,0);a.equal(c.budgetStatus().costBreakdown?.reportedUsd??0,0);
});
