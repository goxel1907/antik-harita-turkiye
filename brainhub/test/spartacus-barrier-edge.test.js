const test=require('node:test');
const assert=require('node:assert/strict');
const {spartacusBarrierEdge,createSpartacus}=require('../spartacus');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('same +1R-before-stop event has unit payoff, including the two actual losing entry forecasts',()=>{
 for(const [p,stop,expected]of [[.52,.020942356718754787,-.0173001413410816],[.51,.022965505693235213,-.032252278527159756]]){
  assert.ok(Math.abs(spartacusBarrierEdge(p,stop)-expected)<1e-12);
  assert.ok(spartacusBarrierEdge(p,stop)<.05);
 }
 assert.ok(spartacusBarrierEdge(.8,.02)>.05);
 assert.equal(spartacusBarrierEdge(null,.02),null);
 assert.equal(spartacusBarrierEdge(.6,0),null);
});
test('published edge calibration matches the offered +1R event',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-edge-contract-'));
 const sp=createSpartacus({root,autoTimers:false});
 assert.equal(sp.status().evCalibration.winR,1);
});
