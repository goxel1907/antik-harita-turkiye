'use strict';
// R2544.210 (kullanıcı 01.12): "sağ taraf kârlı, sol taraf değil; sağ tarafı CANLI'da seçmek için ne yapacağız?"
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const BULGU = 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN';

test('R2544.210 BULGU kapısı: yürütücü yalnız sağdaki sanal cüzdanın çalışanını, aynı anda ve aynı ayarla işler; politika karnesi tutulur', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bulgu210-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, exec: { gate: 'BULGU' } }));
  assert.equal(A.readConfig(root).exec.gate, 'BULGU');
  const box = { now: Date.UTC(2026, 11, 1, 14) }, opens = [];
  const executor = { open: async a => { opens.push(a); return { ok: true }; }, warm: async () => {}, hasOpen: () => false, status: () => ({ enabled: {}, open: [], recent: [], stats: {}, skips: {} }) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor, dataDir: root }), t = l._test; t.setTop(['XUSDT']);
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); } box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  assert.deepEqual(opens.map(o => o.variant), [BULGU], 'yalnız bulgu çalışanı'); assert.equal(opens[0].gate, 'BULGU'); assert.equal(opens[0].side, 'SHORT'); assert.equal(opens[0].maxMs, 60000);
  assert.equal(opens[0].leverage, null, 'JEV seçmez: varsayılan kaldıraç'); assert.equal(Object.keys(t.wallets.BULGU.open).length, 1, 'sağdaki cüzdan da aynı işlemi açtı');
  box.now += 61000; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  assert.equal(t.kanit('BULGU').n, 1, 'OTO CANLI kanıtı BULGU için de tutulur');
});

test('R2544.210 sunucu ve Office: kapı listesinde BULGU; adı sağdaki sanal cüzdanla aynı', () => {
  assert.match(read('server.js'), /\['JEV_DUAYEN','BULGU','KURAL'/);
  assert.match(read('office-dashboard/public/office.html'), /\['BULGU','Bulgu: emilim tersi • 60 sn \(sağdaki sanal cüzdan\)'\]/);
});
