'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fixtures=require('./fixtures/r241-commanders.json');
const {prepareDecisionRequest}=require('../jev-decision');
const {expandMarketPacket}=require('../jev-wire-market');
for(const fixture of fixtures)test('R241 actual blocked Commander '+fixture.id+' fits with protected market truth',()=>{
  const body=structuredClone(fixture.body);
  body.state.coreMarketPacket=expandMarketPacket(body.state.coreMarketPacket);
  body.state.record.evidence=expandMarketPacket(body.state.record.evidence);
  const result=prepareDecisionRequest(body);
  assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  assert.ok(result.diagnostics.bytes<=48000);
  assert.equal(result.diagnostics.coreTruthProtected,true);
  assert.deepEqual(result.body.questions,body.questions);
  assert.deepEqual(result.body.state.record.executablePlans,body.state.record.executablePlans);
});
