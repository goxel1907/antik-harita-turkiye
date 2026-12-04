'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {encodeMarketPacket,expandMarketPacket,internMarketValues}=require('../jev-wire-market');
test('value references preserve repeated nested market facts and timestamps exactly',()=>{
 const row={symbol:'FUTURES_TESTUSDT',side:'LONG',at:1796400000123,low:.00123456789,high:.0023456789,available:false,missing:null,zero:0,note:'Tahmini veri: para veya olasılık değildir.'};const p={a:Array.from({length:30},()=>({...row})),b:Array.from({length:30},()=>({...row})),truth:{exact:.00123456789}};
 const before=encodeMarketPacket(p).packet,out=internMarketValues(before);assert.equal(out.encoded,true);assert.deepEqual(expandMarketPacket(out.packet),p);assert.ok(JSON.stringify(out.packet).length<JSON.stringify(before).length);
});
test('unhelpful interning returns original and reserved user tags cannot become references',()=>{
 const p={unique:{x:1,y:2},literal:['@v',0]};assert.equal(internMarketValues(p).encoded,false);assert.equal(internMarketValues({a:1,b:2}).encoded,false);
});
test('invalid, cyclic and out-of-range value references are rejected',()=>{
 const base={wire:{version:'R2544.34_LOSSLESS_ROWS',fields:{},values:[]},a:['@v',0]};assert.throws(()=>expandMarketPacket(base));base.wire.values=[['@v',0]];assert.throws(()=>expandMarketPacket(base));base.a=['@v',-1];assert.throws(()=>expandMarketPacket(base));
});
test('legacy row packets retain literal @v arrays without a values extension',()=>{
 const p={literal:['@v',0],rows:Array.from({length:30},(_,i)=>({thisIsAReallyLongKeyNameNumberOne:i,thisIsAReallyLongKeyNameNumberTwo:i+1}))};const encoded=encodeMarketPacket(p);assert.equal(encoded.encoded,true);assert.deepEqual(expandMarketPacket(encoded.packet),p);
});
test('raw reserved row tags are skipped rather than reinterpreted by interning',()=>{
 const p={literal:['@rUNKNOWN',1],repeated:Array.from({length:20},()=>({a:'A very long recurring description of the same market fact.',b:1}))};assert.equal(internMarketValues(p).encoded,false);
});
