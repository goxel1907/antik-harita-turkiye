const test=require('node:test'),assert=require('node:assert/strict');
const {renderPositionChartSvg}=require('../market');
const candles=Array.from({length:64},(_,i)=>({at:1796380000000+i*900000,open:100+i*.01,high:101+i*.01,low:99+i*.01,close:100.2+i*.01,volume:10+i}));
test('readable position chart uses system font, four separate price labels and includes offscreen SL/target',()=>{
 const svg=renderPositionChartSvg({symbol:'SOLUSDT',frame:'15m',candles},{side:'LONG',entryPrice:100,stopPrice:90,takeProfit1:120});
 assert.match(svg,/font-family="Arial, Helvetica, sans-serif"/);assert.match(svg,/GİRİŞ/);assert.match(svg,/GÜNCEL SL/);assert.match(svg,/HEDEF/);assert.match(svg,/SON MUM/);assert.doesNotMatch(svg,/FIBO|POZ TP1/);
 const labels=[...svg.matchAll(/data-level-label="[^"]+"[^>]*y="([\d.]+)"/g)].map(m=>+m[1]);assert.equal(labels.length,4);for(let i=1;i<labels.length;i++)assert.ok(labels[i]-labels[i-1]>=40);
 assert.match(svg,/90/);assert.match(svg,/120/);assert.match(svg,/<svg/);assert.match(svg,/15 dakika/);
});
test('readable chart rejects empty candles and escapes text',()=>{
 assert.throws(()=>renderPositionChartSvg({candles:[]},{}));
 const svg=renderPositionChartSvg({symbol:'<script>',candles},{side:'SHORT',entryPrice:100,stopPrice:100.001,takeProfit1:99.999});assert.doesNotMatch(svg,/<script>/);assert.match(svg,/&lt;script&gt;/);
});
test('liquidation label is distinct from liquidity, and offscreen actual liquidation remains visible',()=>{
 const svg=renderPositionChartSvg({symbol:'SOLUSDT',frame:'15m',candles},{side:'LONG',entryPrice:100,stopPrice:90,takeProfit1:120,liquidationPrice:70});assert.match(svg,/BORSA LİKİDASYON/);assert.match(svg,/>70<\/text>/);
});
test('R2544.370: uzak hedef ve uzak likidasyon mumları ezmez; yakın hedef ölçeğe girer; sabit hedefi olmayan işlemde hedef yazılmaz',()=>{
 const {buildPositionChartModel}=require('../market'),dar=candles.map((c,i)=>({...c,open:.0338,high:.0365-i*.00004,low:.0336,close:.03362})),boy=svg=>{const L=[...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="\1" y2="([\d.]+)" stroke="#(?:36d49a|ff6b79)"/g)].flatMap(m=>[+m[2],+m[3]]);assert.ok(L.length>=128);return Math.max(...L)-Math.min(...L)};
 const p={side:'SHORT',entryPrice:.03364,stopPrice:.03385},uzak=renderPositionChartSvg({symbol:'LAYERUSDT',candles:dar},{...p,takeProfit1:.01682,liquidationPrice:.07693}),yok=renderPositionChartSvg({symbol:'LAYERUSDT',candles:dar},p);
 assert.ok(boy(yok)>350,String(boy(yok)));assert.equal(boy(uzak),boy(yok));assert.match(uzak,/HEDEF ↓/);assert.match(uzak,/BORSA LİKİDASYON ↑/);assert.match(uzak,/>0\.07693<\/text>/);
 const yakin=renderPositionChartSvg({symbol:'LAYERUSDT',candles:dar},{...p,takeProfit1:.033});assert.ok(boy(yakin)<boy(yok));assert.doesNotMatch(yakin,/HEDEF ↓/);
 const m=buildPositionChartModel({candles:dar},{...p,takeProfit1:.01682,liquidationPrice:.07693});assert.ok(m.levels.every(l=>l.price>.03&&l.price<.04));assert.ok(m.levels.some(l=>l.name==='GÜNCEL SL'));
 const srv=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','server.js'),'utf8'),f=new Function(srv.match(/const spSabitHedef=.*;/)[0]+'return spSabitHedef')();assert.equal(f({entry:.03364,target:.01682}),null);assert.equal(f({entry:100,target:103}),103);assert.equal(f(null),null);assert.equal(srv.split('takeProfit1:spSabitHedef(spOpen),').length-1,2);
});
