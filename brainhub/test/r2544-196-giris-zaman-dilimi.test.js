'use strict';
// R2544.196 (30.11 teşhis): İlk 3 5 dk giriş kapısında paket 48 kB'a sığdırılırken 5 dk grafik satırı ÖNCE siliniyordu (hattın
// zaman dilimi tanımsız -> varsayılan 15m); 18.11 15:45/16:05/16:25 JEV "DATA_NOT_READY" ile reddetti. Kapı kendi zaman dilimini söyler.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const J = require('../jev-decision.js');
const src = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
const body = (contract, owner) => ({ model: 'm', state: { description: 'd', record: { contract, ...(owner ? { ownerTF: owner } : {}) },
  coreMarketPacket: { chartNarrative: { frames: { '1h': { line: 'h'.repeat(4000) }, '5m': { line: 'a'.repeat(26000) }, '15m': { line: 'b'.repeat(26000) } } } } },
  questions: { q: { type: 'choice', instructions: 'x', criteria: { A: 'a', B: 'b' } } } });
test('R2544.196 kırpmada hattın kendi zaman dilimi en son gider (record.ownerTF)', () => {
  assert.deepEqual(J.prepareDecisionRequest(body('R2544.58_TOP3_V2_GATE', '5m')).diagnostics.fitOmitted, ['NARRATIVE_LINE_15M']);
  assert.deepEqual(J.prepareDecisionRequest(body('R2544.68_ZIRVE5_GATE', '15m')).diagnostics.fitOmitted, ['NARRATIVE_LINE_5M']);
});
test('R2544.196 İlk 3 v2 kapısı 5m, ZİRVE-5 kapısı 15m sahibi olarak gönderilir', () => {
  assert.match(src, /const record=\{contract:'R2544\.58_TOP3_V2_GATE',ownerTF:'5m',/);
  assert.match(src, /const record=\{contract:'R2544\.68_ZIRVE5_GATE',ownerTF:'15m',/);
  assert.match(src, /const ownTF=String\(rec\?\.lifecycle\?\.ownerTF\|\|rec\?\.ownerTF\|\|''\)\.toLowerCase\(\);/);
});
