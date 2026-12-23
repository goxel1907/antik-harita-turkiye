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
