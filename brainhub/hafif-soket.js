'use strict';
// R2544.363 HAFİF SOKET: Node'un yerleşik WebSocket'i sıkıştırılmış akışta her mesajı ayrı ayrı, sırayla açar; çekirdek meşgulken tur başına
// yalnız 1 mesaj okunur. 23.12 CANLI'da ZEC/SKYAI işlem akışı 30 sn geriye düştü (borsada 0,03 sn) ve tetikler ISLEM_BAYAT ile öldü.
// Sıkıştırma teklif edilmezse borsa düz metin gönderir ve bir turda gelen bütün mesajlar birlikte okunur.
// Güvenli dönüş: düz bağlantı açılamadan kapanırsa o adres 10 dk eski (sıkıştırmalı) yolla bağlanır.
const KURESEL = Symbol.for('undici.globalDispatcher.1');
const ADRES = /^wss:\/\/fstream\.binance\.com\//;
const eskiYol = new Map();
function basliksiz(headers) {
  const at = k => /^sec-websocket-extensions$/i.test(String(k));
  if (Array.isArray(headers)) { const n = []; for (let i = 0; i < headers.length; i += 2) if (!at(headers[i])) n.push(headers[i], headers[i + 1]); return n; }
  if (headers && typeof headers === 'object') return Object.fromEntries(Object.entries(headers).filter(([k]) => !at(k)));
  return headers;
}
const dagitici = { dispatch(o, h) { return globalThis[KURESEL].dispatch({ ...o, headers: basliksiz(o.headers) }, h); } };
function HafifSoket(url) {
  const Asil = globalThis.WebSocket, adres = String(url), t = Date.now();
  if (!ADRES.test(adres) || !globalThis[KURESEL] || t < (eskiYol.get(adres) || 0)) return new Asil(url);
  let ws; try { ws = new Asil(url, { dispatcher: dagitici }); } catch { return new Asil(url); }
  let acildi = false;
  ws.addEventListener?.('open', () => { acildi = true; });
  ws.addEventListener?.('close', () => { if (!acildi) eskiYol.set(adres, Date.now() + 600000); });
  return ws;
}
module.exports = { HafifSoket, basliksiz, eskiYol };
