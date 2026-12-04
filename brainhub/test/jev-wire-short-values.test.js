const test=require('node:test'),assert=require('node:assert/strict');
const {internMarketValues,expandMarketPacket}=require('../jev-wire-market');
test('frequent short exact source names fit without dropping or rounding prices and times',()=>{
 const input={rows:Array.from({length:120},(_,i)=>({i,source:'BINANCE_WS',status:'CURRENT',price:20.485+i*.00001,at:1796402788185+i,missing:null,flag:false,zero:0}))};
 const r=internMarketValues(input);assert.equal(r.encoded,true);assert.ok(r.afterBytes<r.beforeBytes-100);
 assert.deepEqual(expandMarketPacket(r.packet),input);
});
test('short unique strings never cause expansion and reserved literal tags stay unchanged',()=>{
 const input={rows:['abcdef','ghijkl','mnopqr']};const r=internMarketValues(input);assert.equal(r.encoded,false);assert.deepEqual(r.packet,input);
 const reserved={values:[['@v',3]],rows:Array(20).fill('BINANCE_WS')};assert.equal(internMarketValues(reserved).encoded,false);
});
