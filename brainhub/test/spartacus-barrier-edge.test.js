const test=require('node:test');
const assert=require('node:assert/strict');
const {spartacusBarrierEdge,createSpartacus}=require('../spartacus');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('reference R2544.232 EV_WIN_R=1.25 barrier edge accepts >=0.52 setups and rejects <=0.45 setups, supporting SMART_LIMIT feeRt',()=>{
 assert.ok(Math.abs(spartacusBarrierEdge(0.52,0.024)-0.12)<1e-12);
 assert.ok(spartacusBarrierEdge(0.52,0.024)>0.05);
 assert.ok(spartacusBarrierEdge(0.45,0.02)<0.05);
 assert.ok(Math.abs(spartacusBarrierEdge(0.50,0.02,0.0006)-0.095)<1e-12);
 assert.ok(spartacusBarrierEdge(0.8,0.02)>0.05);
 assert.equal(spartacusBarrierEdge(null,0.02),null);
 assert.equal(spartacusBarrierEdge(0.6,0),null);
});
test('published edge calibration matches R2544.232 reference winR=1.25',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-edge-contract-'));
 const sp=createSpartacus({root,autoTimers:false});
 assert.equal(sp.status().evCalibration.winR,1.25);
});
