'use strict';
// R2544.86 MODEL KURULU (kullanıcı 27.10: "9Router'dakileri de dene, bağla"; "modellerin çalıştığına emin ol, ortak mutabakat yapacaklar
// aralarında"). Ücretsiz modeller (9Router: Kiro'daki Claude / DeepSeek / GLM ...; OpenRouter ücretsiz havuzu):
//  1) SAĞLIK: her 30 dk her adaya küçük bir JSON sorusu; cevap vermeyen kurula alınmaz (data/model-committee-health.json, Office).
//  2) KURUL: farklı ailelerden en çok 3 sağlıklı üye AYNI ekranı birbirinden habersiz değerlendirir (1. tur).
//  3) MUTABAKAT: oybirliği -> karar. Ayrışma -> 2. tur: her üye diğerlerinin oyunu ve gerekçesini görür, son kararını verir; çoğunluk
//     -> karar; çoğunluk yoksa varsayılan (masa: HOLD, giriş: SKIP). Her üyenin oyu ayrı kaydedilir (ölçüm için).
const fs = require('fs'), path = require('path');
const COMMITTEE_VERSION = 'R2544.86-MODEL-COMMITTEE';
// R2544.92: more families (OpenRouter / 9Router API providers) and the provider of a member (ROUTER:kr = Kiro, ROUTER:gc = Gemini CLI, OR = OpenRouter ...)
const provider = id => { const s = String(id || ''); const m = s.match(/^ROUTER:([a-z0-9-]+)\//i); return m ? 'ROUTER:' + m[1].toLowerCase() : s.split(':')[0]; };
const family = id => { const s = String(id || '').toLowerCase(); return /gemma/.test(s) ? 'GEMMA' : /gemini/.test(s) ? 'GEMINI' : /minimax/.test(s) ? 'MINIMAX' : /claude/.test(s) ? 'CLAUDE' : /llama|maverick|scout/.test(s) ? 'LLAMA' : /mistral|magistral|codestral/.test(s) ? 'MISTRAL' : /kimi/.test(s) ? 'KIMI' : /gpt-oss|openai\//.test(s) ? 'GPTOSS' : /laguna|poolside/.test(s) ? 'POOLSIDE' : /xing/.test(s) ? 'XING' : /dots/.test(s) ? 'DOTS' : /deepseek/.test(s) ? 'DEEPSEEK' : /glm/.test(s) ? 'GLM' : /qwen/.test(s) ? 'QWEN' : /nemotron/.test(s) ? 'NEMOTRON' : s.startsWith('openrouter') ? 'OPENROUTER' : s.split('/')[0] || 'OTHER'; };
// R2544.94 MODEL KARNESİ + KALAN LİMİT (kullanıcı 27.10: "model karnesi ... modellerin office'te kalan limit ve başka gösterge"):
// sağlayıcıların YAYIMLADIĞI ücretsiz sınırlar (kaynak: sağlayıcı sayfaları / mnfst/awesome-free-llm-apis, 27.10). 9Router'ın kendi kota
// sayfası panel girişi ister (401) -> 9Router modellerinde kalan = yayımlanan günlük sınır - BrainHub'ın bugünkü çağrısı (YAKLAŞIK).
const PROVIDER_LIMITS = [
  [/^ROUTER:groq\//i, { perDay:1000, text:'Groq 1000/gün' }],
  [/^ROUTER:(nvidia|nim)\//i, { perDay:10000, text:'NVIDIA 10.000/gün' }],
  [/^ROUTER:ollama\//i, { perDay:null, text:'Ollama Cloud oturum/hafta' }], // R2544.100
  [/^ROUTER:cerebras\//i, { perDay:null, text:'Cerebras jeton kovası' }],
  [/^ROUTER:(cf|cloudflare)/i, { perDay:null, text:'Cloudflare 10k nöron/gün' }],
  [/^ROUTER:mistral\//i, { perDay:null, text:'Mistral ~1/sn' }],
  [/^ROUTER:requesty\//i, { perDay:200, text:'Requesty ücretsiz 200/gün' }], // R2544.119
  [/^ROUTER:(glm|zai)\//i, { perDay:null, text:'GLM aynı anda 1' }],
  [/^ROUTER:(gemini|google|aistudio)\//i, { perDay:null, text:'AI Studio günlük' }],
  [/^ROUTER:kc\//i, { perDay:null, text:'Kilo 200/saat' }],
  [/^ROUTER:kr\//i, { perDay:null, text:'Kiro aylık kota' }],
  [/^ROUTER:gc\//i, { perDay:null, text:'Gemini CLI günlük' }],
  [/^(OR:|FREE:openrouter)/i, { perDay:null, shared:'OR', text:'OpenRouter hesap' }]];
const limitOf = id => (PROVIDER_LIMITS.find(([re]) => re.test(String(id || ''))) || [null, null])[1];
const QUOTA_RE = /quota|limit|exhaust|exceeded|\b429\b|\b402\b|too many|rate.?limit|credits/i;
// MONTHLY / QUOTA = the free allowance is used up (waits for the reset); RATE = the provider is busy right now (429), it comes back by itself
const quotaOf = (err, at) => { const e = String(err || ''); if (!QUOTA_RE.test(e)) return null; const kind = /month/i.test(e) ? 'MONTHLY' : /reached the limit|exhaust|credits|\b402\b|quota/i.test(e) ? 'QUOTA' : 'RATE'; return { at, kind, monthly:kind === 'MONTHLY', text:e.slice(0, 120) }; };
const dayOf = t => new Date(t).toISOString().slice(0, 10);
// R2544.95 (kullanıcı 27.10: "hangilerine anahtar gireceğim"): 9Router'a eklenen sağlayıcıların modelleri kurula katılırken HER SAĞLAYICIDAN
// en çok 3 (toplam 12): NVIDIA 100+ model getirir, tek başına bütün yerleri kapıp Groq / Gemini'yi dışarıda bırakmasın. Ses / gömme / güvenlik
// modelleri (metin trader'ı değil) alınmaz.
const ROUTER_NOT_TEXT = /tts|whisper|embed|rerank|guard|safety|transcri|speech|audio|image-gen|imagen|veo/i;
// R2544.96 (27.10 kurulumdan sonra): 9Router'ın model listesi eski; Groq / NVIDIA'da listedeki modellerin çoğu kalkmış (410 Gone, 404 "does not
// exist"). Kalkmış model 3 gün boyunca yer TUTMAZ (sıradaki model geçer; 3 gün sonra bir kez daha denenir). Sağlayıcının bugün açık olan modelleri
// (candidates) listeden önce gelir ve güçlü-model süzgecinden muaftır (elle seçildiler).
// R2544.120: Cloudflare 403 'AiError: Model ... is not available' (03.11) = not on this account -> gives its seat away like a 404
const GONE_RE = /\[404\]|\b410\b|AiError: Model \S+ is not available|\bGone\b|end of life|does not exist|Not Found|not found|decommission|no longer (available|supported)/i;
const GONE_TTL_MS = 3 * 24 * 3600000;
// R2544.97 (R96 kurulumundan sonra): Groq ücretsiz katmanı tek istekte ~8K jeton kabul eder; masa / sınav paketi (~17K karakter + 4096 cevap)
// "413 Request too large" alır: sağlık yoklamasını geçer ama gerçek soruda hep düşer → o da 3 gün yer tutmaz. Üst üste 3 zaman aşımı (NVIDIA
// ücretsiz kuyruğu GLM 5.3 / DeepSeek V4.1: 110 sn) da öyle; yer sıradaki modele geçer.
const TOO_BIG_RE = /\b413\b|Request too large|maximum context|context.{0,12}(length|window).{0,20}exceed/i;
const SLOW_RE = /timeout|timed out|aborted/i;
// R2544.117 (kullanıcı 03.11: "cloudflare'ı da kurduk ama oradan model gelmiyor"): 02.11 18:06 Cloudflare 6 kez "No active credentials" aldı
// (henüz bağlanmamıştı) -> SICK, 3 gün dışarıda; kullanıcı bağlayınca hiç denenmedi. A not-connected provider now waits only 1 h.
const NOT_CONNECTED_RE = /No active credentials|no credentials|not connected|missing api key|invalid api key|Unauthorized|\b401\b/i;
const unusableWhy = rec => { const e = String(rec?.error || '');
  if (NOT_CONNECTED_RE.test(e)) return 'NOT_CONNECTED';
  if (TOO_BIG_RE.test(e)) return 'TOO_BIG';
  if (GONE_RE.test(e) && !QUOTA_RE.test(e.replace(/\b404\b|\b410\b/g, ''))) return 'GONE';
  if ((rec?.consecutiveFail || 0) >= 3 && SLOW_RE.test(e)) return 'SLOW';
  // R2544.104 (kullanıcı 02.11: "çalışmayan modeller çalışanlar ile değişebilsin"): 6 failures in a row for any other reason than a quota / busy
  // answer -> the seat goes to the next candidate for 3 days (a quota or 429 comes back by itself and keeps its seat)
  if ((rec?.consecutiveFail || 0) >= 6 && !QUOTA_RE.test(e)) return 'SICK';
  return null; };
const GONE_TTL_BY = { NOT_CONNECTED:3600000, TOO_BIG:6 * 3600000 }; // R2544.117: Groq now gets the compact screen -> an old 413 expires in 6 h
const isGone = (rec, now = Date.now()) => { const why = rec && rec.lastOk === false ? unusableWhy(rec) : null; return !!(why && now - (Number(rec.at) || 0) < (GONE_TTL_BY[why] ?? GONE_TTL_MS)); };
// R2544.100: Ollama Cloud free = ONE cloud model at a time -> at most 1 member from it (parallel calls would collide)
// R2544.103: Groq free = ~8K tokens per minute per model (prompt + max_tokens); two Groq members asked in the same minute overflow it
// R2544.112: Google AI Studio quota is per MODEL (each Gemini model its own daily pool) -> up to 5 Gemini seats; a cap may now be above perProvider
// R2544.115: every image-reading model the user connected joins (Gemini: each model its own daily quota); GitHub = Copilot premium requests -> 2
const PROVIDER_CAP = { ollama:1, groq:1, gemini:8, github:2, 'cloudflare-ai':4, 'cloudflare-workers-ai':4, cf:4, nvidia:6, requesty:2 }; // R2544.103 groq:1 (~8K/min budget) // R2544.156 NVIDIA 6: the thinking models get their own time; free, ~40 req/min // R2544.120: cf = Cloudflare in 9Router // R2544.119: Mistral and Cohere are paid (user 03.11) -> no seat; Z.ai Flash 3, Requesty 200/day -> 2
function pickRouterExtras(ids, { have = new Set(), strong = /./, perProvider = 3, max = 12, candidates = [], gone = () => false, caps = PROVIDER_CAP } = {}) {
  const per = new Map(), out = [], cand = new Set(candidates), seen = new Set();
  for (const m of [...(Array.isArray(candidates) ? candidates : []), ...(Array.isArray(ids) ? ids : [])]) {
    if (seen.has(m)) continue; seen.add(m);
    if (have.has(m) || /^(kr|gc|oc)\//.test(m) || /qwen3-coder/.test(m) || ROUTER_NOT_TEXT.test(m) || (!cand.has(m) && !strong.test(m))) continue;
    if (gone('ROUTER:' + m)) continue;
    const p = String(m).split('/')[0], n = per.get(p) || 0; if (n >= (caps?.[p] ?? perProvider)) continue;
    per.set(p, n + 1); out.push(m); if (out.length >= max) break;
  }
  return out;
}
const memberKey = id => String(id || '').replace(/^ROUTER:|^FREE:|^OR:|^OVH:|^KILO:/, ''); // R2544.136: keyless seats share the karne of the same model
// R2544.134: Google AI Studio daily pools (each Gemini model its own) reset at midnight Pacific (TR 11:00 in winter)
const DAILY_POOL = /^ROUTER:gemini\//;
function nextPacificMidnight(t) { try { const p = new Intl.DateTimeFormat('en-US', { timeZone:'America/Los_Angeles', hour12:false, hour:'2-digit', minute:'2-digit', second:'2-digit' }).formatToParts(new Date(t));
  const g = k => Number(p.find(x => x.type === k)?.value || 0), sec = (g('hour') % 24) * 3600 + g('minute') * 60 + g('second'); return t - (t % 1000) + (86400 - sec) * 1000; } catch { return t + 86400000; } }
const avg = (s, n) => n ? Number((s / n).toFixed(3)) : null;
// a vote is scored only when the outcome (R) is known: TAKE is right when R > 0, SKIP is right when R <= 0.
// The edge (avg R of its TAKEs - avg R of its SKIPs) is the number that matters: "always SKIP" gets a high hit rate and no edge.
function scoreAdd(acc, key, decision, R) {
  if (!key || !(decision === 'TAKE' || decision === 'SKIP') || !Number.isFinite(R)) return;
  const s = acc[key] || (acc[key] = { TAKE:{ n:0, sum:0 }, SKIP:{ n:0, sum:0 }, hit:0 });
  s[decision].n++; s[decision].sum += R; if ((decision === 'TAKE') === (R > 0)) s.hit++;
}
function scoreFinish(acc) {
  const out = {};
  for (const [k, s] of Object.entries(acc)) { const n = s.TAKE.n + s.SKIP.n, t = avg(s.TAKE.sum, s.TAKE.n), k2 = avg(s.SKIP.sum, s.SKIP.n);
    out[k] = { n, take:{ n:s.TAKE.n, avgR:t }, skip:{ n:s.SKIP.n, avgR:k2 }, edge:t !== null && k2 !== null ? Number((t - k2).toFixed(3)) : null, hitPct:n ? Math.round(s.hit / n * 100) : null }; }
  return out;
}
// lessons: closed trades (features.committee = shadow or gate record); answers + key: the exam (R from the key, never shown to models)
function scorecard({ lessons = [], answers = [], key = null } = {}) {
  const live = {}, exam = {}, cm = {}; let missed = 0, scored = 0, baseSum = 0, examN = 0, examSum = 0;
  for (const l of Array.isArray(lessons) ? lessons : []) { const c = l?.features?.committee, R = Number(l?.rMultiple); if (!c || !Number.isFinite(R)) continue;
    if (c.error || !c.decision) { missed++; continue; } scored++; baseSum += R; scoreAdd(cm, 'live', c.decision, R);
    for (const v of (c.round1 && c.round1.length ? c.round1 : c.votes) || []) scoreAdd(live, memberKey(v.m), v.d, R); }
  for (const a of Array.isArray(answers) ? answers : []) { const R = Number(key?.[a?.id]?.R); if (!Number.isFinite(R)) continue; examN++; examSum += R;
    if (a.judge === 'COMMITTEE') scoreAdd(cm, 'exam', a.decision, R);
    for (const v of a.round1 || []) if (v.ok !== false) scoreAdd(exam, memberKey(v.member), v.decision, R); }
  const c = scoreFinish(cm);
  return { live:scoreFinish(live), exam:scoreFinish(exam), committee:{ live:c.live || null, exam:c.exam || null, missed, scored, baseR:avg(baseSum, scored), examN, examBaseR:avg(examSum, examN) } };
}
// one row per member for the Office board: health, today's calls, remaining limit, live + exam scorecard
function board({ status = null, freeStatus = null, score = null, now = Date.now() } = {}) {
  const today = dayOf(now), q = freeStatus?.quota || null, pm = new Map((freeStatus?.perModel || []).map(x => [x.model, x]));
  const team = status?.team || [];
  const rows = (status?.members || []).map(m => { const L = limitOf(m.id) || {}, same = m.day === today, used = same ? (m.callsToday || 0) : 0, okN = same ? (m.okToday || 0) : 0;
    const orModel = /^OR:/.test(m.id) ? m.id.slice(3) : null, p = orModel ? pm.get(orModel) : null, k = memberKey(m.id);
    const cool = p && p.cooldownUntil > now ? Math.ceil((p.cooldownUntil - now) / 60000) : null;
    return { id:m.id, key:k, family:m.family || family(m.id), healthy:m.healthy === true, inTeam:team.includes(m.id), today:{ calls:used, ok:okN, avgMs:same && used ? Math.round((m.msToday || 0) / used) : null },
      limit:{ text:L.text || null, perDay:L.perDay || null, remaining:L.perDay ? Math.max(0, L.perDay - used) : null, approx:!!L.perDay, account:L.shared === 'OR' && q ? { used:q.used, limit:q.limit, remaining:q.remaining ?? Math.max(0, q.limit - q.used) } : null, cooldownMin:cool },
      quota:m.quota || (m.lastOk === false ? quotaOf(m.error, m.at || null) : null), lastError:m.lastOk === false ? (m.error || null) : null, live:score?.live?.[k] || null, exam:score?.exam?.[k] || null }; });
  rows.sort((a, b) => (b.inTeam - a.inTeam) || (b.healthy - a.healthy) || (((b.live?.n || 0) + (b.exam?.n || 0)) - ((a.live?.n || 0) + (a.exam?.n || 0))));
  return { at:now, rows, orAccount:q ? { used:q.used, limit:q.limit, remaining:q.remaining ?? Math.max(0, q.limit - q.used) } : null, committee:score?.committee || null };
}
const PROBE_SYSTEM = 'Health check. Answer ONLY with this JSON and nothing else: {"ok":true,"model":"<your model name>"}';
const validProbe = t => { try { return JSON.parse(String(t || '').match(/\{[\s\S]*\}/)?.[0]).ok === true; } catch { return false; } };
// members: [{ id, call:async({system,prompt,validate,role})=>({ok,text,model}) }]  (id = 'ROUTER:kr/claude-sonnet-4.5' or 'FREE:openrouter')
// R2544.130 (kullanıcı 09.11 "önerilerini yap"; 09.11 ölçüm: kurul düşünme ortanca 111 sn, en çok 303 sn): debateSkipShare - when at least
// that share of 3+ first-round voters already agree, the debate round is skipped (consensus STRONG_MAJORITY)
function createCommittee({ members: membersIn = [], healthFile = null, clock = () => Date.now(), size = 3, probeEveryMs = 60 * 60000, timeoutMs = 120000, prefer = null, debateSkipShare = null, forgive = null } = {}) {
  // R2544.92: members may be a function (re-discovered: models added to 9Router / OpenRouter join without a code change)
  let health = {}; try { if (healthFile) health = JSON.parse(fs.readFileSync(healthFile, 'utf8')).health || {}; } catch {}
  // R2544.96: the members function is told which models are gone (from THIS committee's own health)
  // R2544.156: `forgive(id, rec)` = an old verdict that no longer holds (the seat got the time it needed) - the seat gets its chance again
  const ctx = { gone:id => !(typeof forgive === 'function' && health[id] && forgive(id, health[id])) && isGone(health[id], clock()) };
  const membersNow = () => { try { const m = typeof membersIn === 'function' ? membersIn(ctx) : membersIn; return Array.isArray(m) ? m : []; } catch { return []; } };
  let probing = false, lastProbeAt = 0;
  const save = () => { if (!healthFile) return; try { fs.mkdirSync(path.dirname(healthFile), { recursive:true }); fs.writeFileSync(healthFile + '.tmp', JSON.stringify({ version:COMMITTEE_VERSION, at:new Date(clock()).toISOString(), health }, null, 1)); fs.renameSync(healthFile + '.tmp', healthFile); } catch {} };
  // R2544.94: today's counters (calls / ok / ms, probes included: they spend quota too) and a quota flag read from the error text
  const mark = (id, ok, extra = {}) => { const h = health[id] || { ok:0, fail:0 }, today = dayOf(clock()), same = h.day === today, err = String(extra.error || '');
    health[id] = { ...h, ...extra, lastOk:ok, at:clock(), ok:(h.ok || 0) + (ok ? 1 : 0), fail:(h.fail || 0) + (ok ? 0 : 1), consecutiveFail:ok ? 0 : (h.consecutiveFail || 0) + 1,
      ...(ok ? { quickTimeouts:0, lastQuickTimeoutAt:null } : {}),
      day:today, callsToday:(same ? h.callsToday || 0 : 0) + 1, okToday:(same ? h.okToday || 0 : 0) + (ok ? 1 : 0), msToday:(same ? h.msToday || 0 : 0) + (Number(extra.latencyMs) || 0),
      quota:ok ? null : quotaOf(err, clock()) || (h.quota || null) };
    // R2544.134 KOTA UYKUSU + BÜTÇE (09.11: Gemini 4 Argon 367 quota errors in a row, still asked 27 times today): a daily-pool member that
    // keeps answering "quota" for 3 minutes (a per-minute 429 clears within a minute) sleeps until the pool resets; the answers it gave in
    // that pool day are remembered as its daily allowance (capSeen) and spread over the next days.
    if (DAILY_POOL.test(id)) { const r = health[id], qd = nextPacificMidnight(clock()), sameQ = h.qDay === qd;
      r.qDay = qd; r.okQ = (sameQ ? h.okQ || 0 : 0) + (ok ? 1 : 0);
      // R342: on a new Pacific day without prior quota sleep, gradually relax stale small capSeen ceilings.
      if (!sameQ && h.capSeen > 0 && !h.sleepUntil) r.capSeen = h.capSeen >= 120 ? null : Math.round(h.capSeen * 2 + 10);
      if (ok) { r.quotaSince = null; r.sleepUntil = null; }
      else if (QUOTA_RE.test(err)) { r.quotaSince = h.quotaSince || clock();
        if (clock() - r.quotaSince >= 3 * 60000 && r.consecutiveFail >= 3) { r.sleepUntil = qd; r.capSeen = Math.max(h.capSeen || 0, r.okQ); } } } };
  const sleeping = m => (health[m.id]?.sleepUntil || 0) > clock();
  // pace: a daily-pool member with a known allowance may use only its share of the pool day so far (+2), so the night keeps voters
  const paceOk = m => { if (!DAILY_POOL.test(m.id)) return true; const x = health[m.id]; if (!(x?.capSeen > 0)) return true;
    const qd = nextPacificMidnight(clock()), frac = Math.min(1, Math.max(0, (clock() - (qd - 86400000)) / 86400000)), used = x.qDay === qd ? x.okQ || 0 : 0;
    return used < x.capSeen * frac + 2; };
  // R2544.134 KARNE: the desk ranks members by their measured exit calls (top3-hunter committeeKarne); a benched member does not sit
  let karne = {}; const karneOf = m => karne[memberKey(m.id)] || karne[health[m.id]?.model] || null;
  const benched = m => karneOf(m)?.bench === true, scoreOf = m => Number(karneOf(m)?.score) || 0;
  function setRank(k) { karne = k && typeof k.models === 'object' ? k.models : {}; return Object.keys(karne).length; }
  // R2544.90: the timer is cleared when the answer comes (an open timer kept every test process alive ~2 min; deploy runs tests one by one)
  const withTimeout = (p, ms) => { let t; return Promise.race([Promise.resolve(p).finally(() => clearTimeout(t)), new Promise(r => { t = setTimeout(() => r({ ok:false, reason:'COMMITTEE_TIMEOUT' }), ms); })]); };
  // R2544.100: a member that answered "busy" (429, not a monthly quota) is asked again after 10 min instead of waiting for the hourly probe
  const RETRY_BUSY_MS = 10 * 60000;
  const busyAgain = m => { const h = health[m.id]; if (!h || h.lastOk !== false) return false;
    const errStr = String(h.error || ''), ageOk = clock() - (Number(h.at) || 0) >= RETRY_BUSY_MS;
    if (ageOk && (h.consecutiveFail || 0) <= 2 && /EMPTY_ANSWER|RESPONSE_SCHEMA_INVALID|RESPONSE_TRUNCATED/i.test(errStr)) return true;
    if (!/\b429\b|RATE_LIMIT|fetch failed|ECONNREFUSED|ECONNRESET|socket hang up/i.test(errStr)) return false; /* R2544.101: 9Router down at boot -> back in 10 min, not 1 h */
    const q = quotaOf(h.error, h.at); return q?.kind !== 'MONTHLY' && ageOk; };
  async function probe({ force = false } = {}) {
    if (probing) return null;
    // R2544.104 (kullanıcı 02.11: "neden bekliyor, yüzlerce model var"): a member that was never asked (a new candidate that took a dropped
    // model's seat) is asked on the next 5-min tick, not at the next hourly probe -> a dead seat is refilled within minutes
    const due = force || clock() - lastProbeAt >= probeEveryMs, list = (due ? membersNow() : membersNow().filter(m => busyAgain(m) || !health[m.id])).filter(m => !sleeping(m)); // R2544.134: a sleeper is not probed
    if (!list.length) return null; probing = true; if (due) lastProbeAt = clock();
    try {
      await Promise.all(list.map(async m => { const t0 = clock(); let r;
        try { r = await withTimeout(m.call({ system:PROBE_SYSTEM, prompt:'ping', validate:validProbe, role:'TRADER' }), 120000); } /* R2544.91: Gemini Pro thinks long */ catch (e) { r = { ok:false, reason:String(e?.message || e).slice(0, 160) }; }
        mark(m.id, !!(r?.ok && validProbe(r.text)), { latencyMs:clock() - t0, model:r?.model || null, error:r?.ok ? null : String(r?.reason || r?.detail || 'FAILED').slice(0, 200), probedAt:clock() }); }));
      save(); return healthy().map(m => m.id);
    } finally { probing = false; }
  }
  // healthy = last probe or last real call ok; never more than 2 consecutive failures
  // R2544.140 (09.11 16:38: after one slow round 8 of 26 were 'healthy' - a single 60 s timeout took a member out until the hourly probe):
  // a timeout is slowness, not sickness; the member keeps its seat until 3 failures in a row. Any other error still takes it out at once.
  const SLOW_RE = /COMMITTEE_TIMEOUT|aborted due to timeout|QUICK_TIMEOUT/i;
  function healthy() { return membersNow().filter(m => { const h = health[m.id]; if (!h || sleeping(m)) return false; const slow = h.lastOk === false && SLOW_RE.test(String(h.error || ''));
    return (h.lastOk === true || slow) && (h.consecutiveFail || 0) < 3; }); }
  // up to `size` members from different families first (diversity), then fill
  // R2544.115 (kullanıcı 02.11: "resim kabul eden bütün modelleri bu iş için görevlendir"): `prefer` (the members that can SEE the chart)
  // sit first, spread over providers round-robin; the rest of the seats keep the old one-family-at-a-time spread. n = this decision's team size.
  function pick(n = size) {
    const h = healthy().filter(m => !benched(m) && paceOk(m)), out = [], fams = new Set(), byProv = new Map();
    // R2544.117 (03.11 06:00 Gemini günlük kotası bitti, kurul 1/15): inside every provider the member used least TODAY sits first
    // R2544.134: the measured karne first (better exit calls sit first), then the least used today
    const day = dayOf(clock()), used = m => { const x = health[m.id]; return x && x.day === day ? x.callsToday || 0 : 0; };
    h.sort((a, b) => (scoreOf(b) - scoreOf(a)) || (used(a) - used(b)));
    if (typeof prefer === 'function') {
      const pv = new Map(); for (const m of h) { let ok = false; try { ok = prefer(m.id) === true; } catch {} if (!ok) continue; const p = provider(m.id); if (!pv.has(p)) pv.set(p, []); pv.get(p).push(m); }
      let more = true; while (out.length < n && more) { more = false; for (const list of pv.values()) { if (!list.length) continue; const m = list.shift(); out.push(m); fams.add(family(m.id)); more = true; if (out.length >= n) break; } }
    }
    const size = n;
    for (const m of h) { if (out.includes(m)) continue; const p = provider(m.id); if (!byProv.has(p)) byProv.set(p, []); byProv.get(p).push(m); }
    // round-robin over providers, one new family at a time: a provider running out of quota never empties the table
    let moved = true;
    while (out.length < size && moved) { moved = false;
      for (const list of byProv.values()) { const i = list.findIndex(m => !fams.has(family(m.id))); if (i < 0) continue; const m = list.splice(i, 1)[0]; out.push(m); fams.add(family(m.id)); moved = true; if (out.length >= size) break; } }
    for (const m of h) { if (out.length >= size) break; if (!out.includes(m)) out.push(m); }
    return out;
  }
  // R2544.131: tmo = this call's time limit; soft = a quick vote's time-out does not make the member sick (slow but good members keep their desk seat)
  // R2544.141: a member may carry its own time (a thinking model: m.timeoutMs); the quick vote passes its own short limit
  async function ask(m, system, prompt, validate, parse, tmo = Math.max(timeoutMs, Number(m?.timeoutMs) || 0), soft = false, noHealth = false, fastReview = false, reviewSignal = null) {
    const t0 = clock(); let r;
    try { r = await withTimeout(m.call({ system, prompt, validate, role:'TRADER', ...(fastReview?{fastReview:true,reviewTimeoutMs:Math.max(1,tmo-100),...(reviewSignal?{reviewSignal}:{})}:{}) }), tmo); } catch (e) { r = { ok:false, reason:String(e?.message || e).slice(0, 160) }; }
    if(fastReview&&reviewSignal?.aborted&&!/429|RATE|QUOTA|403|404|503/i.test(r?.reason||''))return {member:m.id,ok:false,vote:null,ms:clock()-t0,error:'CANDIDATE_WITHDRAWN'};
    const p = r?.ok ? parse(r.text) : null, ok = !!p?.ok;
    // R2544.148: a KEŞİF forecast never touches the desk's health record (neither a bad answer nor a quota answer benches a desk member)
    if (noHealth) return { member:m.id, model:r?.model || null, ok, vote:ok ? p : null, ms:clock() - t0, error:ok ? null : String(r?.reason || p?.reason || 'FAILED').slice(0, 160), img:r?.img === true, compact:r?.compact === true, imgError:r?.imgError || null };
    if (soft && !ok && /TIMEOUT/i.test(String(r?.reason || ''))) {
      const hPrev = health[m.id] || { ok:0, fail:0 };
      health[m.id] = { ...hPrev, quickTimeouts:(hPrev.quickTimeouts || 0) + 1, lastQuickTimeoutAt:clock() };
      return { member:m.id, model:r?.model || null, ok:false, vote:null, ms:clock() - t0, error:'QUICK_TIMEOUT' };
    }
    mark(m.id, ok, { latencyMs:clock() - t0, model:r?.model || health[m.id]?.model || null, error:ok ? null : String(r?.reason || p?.reason || 'FAILED').slice(0, 200) });
    return { member:m.id, model:r?.model || null, ok, vote:ok ? p : null, ms:clock() - t0, error:ok ? null : String(r?.reason || p?.reason || 'FAILED').slice(0, 160),
      img:r?.img === true, compact:r?.compact === true, imgError:r?.imgError || null }; // R2544.115: did this member see the chart / the compact screen
  }
  // field = the voted key ('decision' | 'action'); fallback = value when there is no majority
  // R2544.87 SEATS: each member owns a part of the screen (e.g. 1d/4h, 1h/15m, 5m+flow, risk); the seat text is added to its system prompt
  // R2544.131 quick: one round with the n fastest healthy members (measured time today), callTimeoutMs each; the caller reads the votes
  function pickFast(n) {
    const lat = m => { const x = health[m.id] || {}; return x.callsToday ? (x.msToday || 0) / x.callsToday : (Number(x.latencyMs) || 1e9); };
    return healthy().filter(m => !benched(m)).sort((a, b) => lat(a) - lat(b)).slice(0, n);
  }
  async function quick({ system, prompt, validate, parse, size:n = 3, callTimeoutMs = 8000 }) {
    const team = pickFast(n); if (!team.length) return { ok:false, reason:'COMMITTEE_NO_HEALTHY_MEMBER', votes:[] };
    const r1 = await Promise.all(team.map(m => ask(m, system, prompt, validate, parse, callTimeoutMs, true))); save();
    return { ok:r1.some(x => x.ok), votes:r1, rounds:1, voters:r1.filter(x => x.ok).length, version:COMMITTEE_VERSION };
  }
  // R2544.148 KEŞİF: every healthy member that passes `filter` answers the same question on its own (no seats, no debate, no majority);
  // the caller keeps each answer. A benched member (benched for its EXIT calls) still forecasts: that is a different skill and it is
  // measured separately. Daily-pool members keep their pace. A time-out here is slowness, never sickness (soft).
  const QUICK_TIMEOUT_COOL_MS = 10 * 60000;
  const quickCooling = m => {
    const h = health[m.id];
    return Boolean(h && (h.quickTimeouts || 0) >= 2 && Number.isFinite(h.lastQuickTimeoutAt) && clock() >= h.lastQuickTimeoutAt && clock() - h.lastQuickTimeoutAt < QUICK_TIMEOUT_COOL_MS);
  };
  let recoveryAt=-Infinity;const providerProbe349=new Map();
  const quickBusy=new Set(),reviewHistory=new Map(),seatWaiters=new Set();
  function waitForSeat(signal,delay){
    return new Promise(resolve=>{
      const done=()=>{seatWaiters.delete(done);clearTimeout(timer);signal.removeEventListener('abort',done);resolve()};
      const timer=setTimeout(done,delay);timer.unref?.();
      seatWaiters.add(done);signal.addEventListener('abort',done,{once:true});
      if(signal.aborted)done();
    });
  }
  // Only schema-validated answers to a real fast review count. A ping is not an opinion.
  function voteRank(id){
    const x=reviewHistory.get(id);
    if(!x||clock()<x.at||clock()-x.at>10*60000)return 1;
    return x.ok&&x.ms<=3000?0:x.ok?1:2;
  }
  const lastFastSeat=new Map();
  async function poll({ system, prompt, validate, parse, size:n = 99, filter = null, callTimeoutMs = null, onProgress = null, fastReview = false, waitSignal = null, reviewSignal = null }) {
    if(fastReview&&reviewSignal?.aborted)return {ok:false,reason:'CANDIDATE_WITHDRAWN',votes:[],asked:0};
    const fastBounded = Number(callTimeoutMs) > 0;
    const shortFastPoll = fastBounded && Number(callTimeoutMs) <= 8000;
    const ready=healthy().filter(m=>(!fastReview||!quickBusy.has(m.id))&&(!fastBounded||!benched(m))&&paceOk(m)&&(typeof filter!=='function'||filter(m.id)===true));
    const eligible=ready.filter(m=>!shortFastPoll||!quickCooling(m));
    const progressive=typeof onProgress==='function'&&shortFastPoll;
    // Only a soft timeout can be probed. Keep health, provider, pace and bench exclusions.
    const recoveryMs=fastReview&&progressive?30000:60000;
    const memberRecoveryMs=m=>{const qt=health[m.id]?.quickTimeouts||0;return qt<=2?recoveryMs:Math.min(15*60000,recoveryMs*Math.pow(2,Math.min(5,qt-2)));};
    const chronicallySlow=m=>{const h=health[m.id]||{};return shortFastPoll&&(h.callsToday||0)>=4&&((h.msToday||0)/h.callsToday)>Number(callTimeoutMs)*2&&(h.quickTimeouts||0)>=4&&voteRank(m.id)!==0;};
    // Allow one recovery in a vacant seat. Never displace a ready voter or skip its cooldown.
    const vacant=fastReview&&eligible.length===1&&Number(n)>1;
    const cooling=ready.filter(x=>!eligible.includes(x)&&!chronicallySlow(x));
    if(progressive&&(!eligible.length||vacant)&&cooling.length&&clock()-recoveryAt>=(fastReview?5000:recoveryMs)){
      const dueAt=m=>health[m.id].lastQuickTimeoutAt+memberRecoveryMs(m);
      const last=m=>providerProbe349.get(provider(m.id))??-Infinity;
      const readyAt=m=>fastReview?Math.max(dueAt(m),last(m)+(provider(m.id).startsWith("ROUTER:")?10000:5000)):dueAt(m);
      const m=cooling.sort((a,b)=>Number(readyAt(a)>clock())-Number(readyAt(b)>clock())||
        (fastReview?last(a)-last(b):0)||dueAt(a)-dueAt(b))[0];
      if(clock()>=readyAt(m)){eligible.push(m);recoveryAt=clock();if(fastReview)providerProbe349.set(provider(m.id),recoveryAt);}
    }
    if(progressive&&!eligible.length&&fastReview&&waitSignal&&!waitSignal.aborted){
      // No request has started. A free seat may appear while Goxel builds this SAME review.
      // Never share a vote. One recheck, with all health, pace, busy and cooldown gates intact.
      const start=clock();
      const fastBusy=[...quickBusy].some(id=>(health[id]?.quickTimeouts||0)<2);
      const due=cooling.length?Math.max(recoveryAt+5000,Math.min(...cooling.map(m=>Math.max(health[m.id].lastQuickTimeoutAt+memberRecoveryMs(m),
        (providerProbe349.get(provider(m.id))??-Infinity)+(provider(m.id).startsWith("ROUTER:")?10000:5000)))))-start:Infinity;
      if(fastBusy||due>0&&due<=1200){
        await waitForSeat(waitSignal,Math.min(1200,due>0?due:1200));
        if(!waitSignal.aborted&&clock()>=start&&clock()-start<=1200)
          return poll({system,prompt,validate,parse,size:n,filter,callTimeoutMs,onProgress,fastReview,reviewSignal});
      }
    }
    if(progressive&&!eligible.length)return {ok:false,reason:ready.length?'QUICK_COOLING':'NO_ELIGIBLE_MEMBER',votes:[],asked:0};
    let team;
    if (fastBounded) {
      const today = dayOf(clock());
      const lat = m => {
        const x = health[m.id] || {};
        return x.day === today && x.callsToday ? (x.msToday || 0) / x.callsToday : (Number(x.latencyMs) || 1e9);
      };
      // Prefer actual validated vote latency, not probe speed. Freeze rank for this poll.
      const ranks=new Map();
      if(fastReview&&progressive)for(const m of eligible){
        const rank=voteRank(m.id);
        ranks.set(m,{rank,ms:rank===0?reviewHistory.get(m.id).ms:lat(m)});
      }
      eligible.sort((a,b)=>ranks.size?
        ranks.get(a).rank-ranks.get(b).rank||
        Math.floor(ranks.get(a).ms/100)-Math.floor(ranks.get(b).ms/100)||
        (lastFastSeat.get(a.id)||0)-(lastFastSeat.get(b.id)||0)||
        ranks.get(a).ms-ranks.get(b).ms||lat(a)-lat(b):lat(a)-lat(b));
      // Reserve unproven members for subsequent symbols. Retain every proven fast voter up to the existing limit.
      const requested=Math.max(1,Number(n)||99);
      const proven=eligible.filter(m=>ranks.get(m)?.rank===0).length;
      const target=fastReview&&progressive&&requested>=4&&eligible.length>=4
        ?Math.min(requested,Math.max(3,proven+1)):requested;
      // R303: preserve fastest-first order while preventing one rate-limited provider from taking every seat.
      team = [];
      for (const capPerProv of [1, 2, target]) {
        if (team.length >= target) break;
        const counts = new Map();
        for (const chosen of team) counts.set(provider(chosen.id), (counts.get(provider(chosen.id)) || 0) + 1);
        for (const m of eligible) {
          if (team.length >= target) break;
          if (team.includes(m)) continue;
          // In pass 1-2, only diversify among reasonably fast candidates (<= 3x callTimeoutMs); slow 45s+ probes stay behind fast ones.
          if (capPerProv < target && lat(m) > Number(callTimeoutMs) * 3 && team.length > 0) continue;
          const p = provider(m.id), c = counts.get(p) || 0;
          if (c >= capPerProv) continue;
          counts.set(p, c + 1);
          team.push(m);
        }
      }
    } else {
      team = eligible.slice(0, Math.max(1, Number(n) || 99));
    }
    if (!team.length) return { ok:false, reason:'COMMITTEE_NO_HEALTHY_MEMBER', votes:[] };
    // R2544.150: prompt may be a function of the member id (KEŞİF: every model its own role and its own record -> no herd)
    const promptOf = m => { if (typeof prompt !== 'function') return prompt; try { return String(prompt(m.id)); } catch { return ''; } };
    const tmo = fastBounded ? Number(callTimeoutMs) : null;
    // R303: in fastBounded advisory polls, timeouts stay soft (QUICK_TIMEOUT) while 429/404/503 bench immediately; KEŞİF keeps noHealth=true.
    const tasks = team.map(async m => {
      const quick=fastReview&&progressive;
      if(quick){quickBusy.add(m.id);if(fastReview)lastFastSeat.set(m.id,clock());}
      try{
        const result=await ask(m, system, promptOf(m), validate, parse, tmo || Math.max(timeoutMs, Number(m?.timeoutMs) || 0), true, !fastBounded,quick,reviewSignal);
        if(quick&&result.error!=='CANDIDATE_WITHDRAWN')reviewHistory.set(m.id,{at:clock(),ok:result.ok,ms:result.ms});
        return result;
      }
      finally{if(quick){quickBusy.delete(m.id);for(const done of [...seatWaiters])done()}}
    });
    if(progressive){
      const received=[];
      for(const job of tasks)job.then(row=>{
        if(!row.ok)return;
        received.push(row);
        try{onProgress({votes:received.slice(),asked:team.length})}catch{}
      },()=>{});
    }
    let r1;
    if (fastBounded && tasks.length >= 3) {
      const quorum = Math.min(3, Math.floor(tasks.length / 2) + 1);
      const tStart = clock();
      r1 = await new Promise(resolve => {
        const out = new Array(tasks.length).fill(null);
        let done = 0, okCnt = 0, settled = false;
        tasks.forEach((p, idx) => p.then(res => {
          out[idx] = res;
          done++;
          if (res?.ok) okCnt++;
          if (!settled && (okCnt >= quorum || done === tasks.length)) {
            settled = true;
            resolve(out.map((v, j) => v || { member:team[j].id, model:null, ok:false, vote:null, ms:clock() - tStart, error:'EARLY_QUORUM_NOT_WAITED', pending:true }));
          }
        }));
      });
      Promise.allSettled(tasks).then(() => { try { save(); } catch {} });
    } else {
      r1 = await Promise.all(tasks);
      if (fastBounded) save();
    }
    return { ok:r1.some(x => x.ok), votes:r1, rounds:1, voters:r1.filter(x => x.ok).length, asked:team.length, version:COMMITTEE_VERSION };
  }
  // R2544.174 (13.11 gece: masa ÇIK kararı 3,5-4 dk sürdü - PLAY 06:37->06:41, JCT 06:55->06:59 - birinci tur EN YAVAŞ modeli, ikinci tur yine en
  // yavaşı bekliyordu; kullanıcı "modeller hızlı yanıt versin", 16.11 "codexle beraber düzelt"): `early` = as soon as MORE THAN HALF OF THE WHOLE
  // TEAM gave the same answer, the decision is taken - the late answers cannot change a majority of all seats; they still finish in the background
  // (health, karne). `round2Ms` = the debate round has its own short limit. Defaults keep the old behaviour (entry committee unchanged).
  async function decide({ system, prompt, validate, parse, field, fallback, roles = null, reasonOf = v => v?.reasonTr || '', size:teamSize = null, early = false, round2Ms = null, callTimeoutMs = null }) {
    const team = pick(Number(teamSize) > 0 ? Number(teamSize) : size); if (!team.length) { save(); return { ok:false, reason:'COMMITTEE_NO_HEALTHY_MEMBER', votes:[] }; }
    // R2544.91: seats go to the preferred model family first (Claude = price action even when Gemini is missing), then by order
    const seatMap = assignSeats(team, roles), seatOf = i => seatMap[i] || null, sysOf = i => seatOf(i) ? system + '\n\nYOUR SEAT AT THE DESK: ' + seatOf(i).text : system;
    const askFirst=(m,i)=>Number(callTimeoutMs)>0?ask(m,sysOf(i),prompt,validate,parse,Number(callTimeoutMs),true):ask(m,sysOf(i),prompt,validate,parse);
    const p1 = team.map((m, i) => askFirst(m,i).then(x => ({ ...x, seat:seatOf(i)?.key || null })));
    const need = Math.floor(team.length / 2) + 1, t1 = clock();
    const r1 = !early || team.length < 3 ? await Promise.all(p1) : await new Promise(res => { const out = new Array(p1.length).fill(null), c = {}; let done = 0, fired = false;
      p1.forEach((p, i) => p.then(x => { out[i] = x; done++; if (fired) return;
        const k = x.ok ? x.vote[field] : null; if (k !== null && k !== undefined) c[k] = (c[k] || 0) + 1;
        if ((k !== null && k !== undefined && c[k] >= need) || done === p1.length) { fired = true;
          res(out.map((y, j) => y || { member:team[j].id, model:null, ok:false, vote:null, ms:clock() - t1, error:'EARLY_MAJORITY_NOT_WAITED', pending:true, seat:seatOf(j)?.key || null })); } }));
    });
    if (early && r1.some(x => x.pending)) { const v = r1.filter(x => x.ok), c = {}; for (const x of v) c[x.vote[field]] = (c[x.vote[field]] || 0) + 1;
      const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; save();
      return { ok:true, final:top[0], consensus:'EARLY_MAJORITY', votes:r1, round2:null, rounds:1, voters:v.length, team:team.length, need, ms:clock() - t1, replaced:[], version:COMMITTEE_VERSION }; }
    // R2544.120 RESERVE SEATS (03.11 09:06 + 09:36: the MEGA desk asked 5, 4 answered an error -> one voter, no decision twice): when fewer than
    // 3 answered, every empty seat is given ONCE to a healthy member that was not asked (the failed ones are already marked sick by ask)
    const replaced = [], want = Math.min(3, team.length);
    if (r1.filter(x => x.ok).length < want) {
      const asked = new Set(team.map(m => m.id)), empty = r1.map((x, i) => x.ok ? -1 : i).filter(i => i >= 0);
      const reserves = pick(team.length + empty.length).filter(m => !asked.has(m.id)).slice(0, empty.length);
      const rb = await Promise.all(reserves.map((m, k) => askFirst(m,empty[k]).then(x => ({ ...x, seat:seatOf(empty[k])?.key || null, reserveFor:r1[empty[k]].member }))));
      reserves.forEach((m, k) => { const i = empty[k]; replaced.push({ member:r1[i].member, error:r1[i].error, seat:r1[i].seat, by:m.id }); team[i] = m; r1[i] = rb[k]; });
    }
    const v1 = r1.filter(x => x.ok);
    const tally = vs => { const c = {}; for (const v of vs) c[v.vote[field]] = (c[v.vote[field]] || 0) + 1; return c; };
    const majority = (vs) => { const c = tally(vs), need = Math.floor(vs.length / 2) + 1; const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return top && top[1] >= need ? top[0] : null; };
    if (!v1.length) { save(); return { ok:false, reason:'COMMITTEE_NO_ANSWER', votes:r1, rounds:1, replaced }; }
    const unanimous = Object.keys(tally(v1)).length === 1;
    if (!unanimous && Number(debateSkipShare) > 0 && v1.length >= 3) { const top = Object.entries(tally(v1)).sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] / v1.length >= Number(debateSkipShare)) { save(); return { ok:true, final:top[0], consensus:'STRONG_MAJORITY', votes:r1, round2:null, rounds:1, voters:v1.length, replaced, version:COMMITTEE_VERSION }; } }
    if (unanimous || v1.length === 1) { save(); return { ok:true, final:v1.length >= 2 ? v1[0].vote[field] : fallback, consensus:v1.length >= 2 ? 'UNANIMOUS' : 'SINGLE_VOTER_DEFAULT', votes:r1, round2:null, rounds:1, voters:v1.length, replaced, version:COMMITTEE_VERSION }; }
    // round 2: each member sees the others' views and gives a final answer
    const views = v1.map((x, i) => `Trader ${String.fromCharCode(65 + i)}${x.seat ? ' (' + x.seat + ')' : ''}: ${x.vote[field]} — ${reasonOf(x.vote)}`).join('\n');
    const r2 = await Promise.all(v1.map(x => { const i = team.findIndex(m => m.id === x.member);
      const sys2 = sysOf(i) + '\n\nOther traders on the desk looked at the SAME screen from their own seats and disagree:\n' + views + '\nWeigh their arguments against the chart, then give your FINAL answer in the same JSON format.';
      return (Number(round2Ms) > 0 ? ask(team[i], sys2, prompt, validate, parse, Number(round2Ms)) : ask(team[i], sys2, prompt, validate, parse)).then(y => ({ ...y, seat:x.seat })); })), v2 = r2.filter(x => x.ok);
    const fin = v2.length >= 2 ? majority(v2) : null;
    save();
    return { ok:true, final:fin ?? fallback, consensus:fin ? 'MAJORITY_AFTER_DEBATE' : 'NO_MAJORITY_DEFAULT', votes:r1, round2:r2, rounds:2, voters:v2.length, replaced, version:COMMITTEE_VERSION };
  }
  function assignSeats(team, roles) {
    if (!Array.isArray(roles) || !roles.length) return [];
    const out = new Array(team.length).fill(null), taken = new Set(), fam = team.map(m => family(m.id));
    for (let pass = 0; pass < 3; pass++) for (const r of roles) { if (taken.has(r)) continue; const pref = (r.prefer || [])[pass]; if (!pref) continue;
      const i = fam.findIndex((f, k) => f === pref && !out[k]); if (i >= 0) { out[i] = r; taken.add(r); } }
    const rest = roles.filter(r => !taken.has(r));
    for (let k = 0; k < team.length; k++) if (!out[k]) out[k] = rest.length ? rest.shift() : roles[k % roles.length];
    return out;
  }
  // R2544.103: compare by id - the members function builds new objects on every call, so includes(m) was always false and Office showed
  // every model as sick since R2544.92 (the committee itself picked healthy members correctly)
  function status() { const ok = new Set(healthy().map(m => m.id)); return { version:COMMITTEE_VERSION, members:membersNow().map(m => ({ id:m.id, family:family(m.id), ...(health[m.id] || {}), healthy:ok.has(m.id) })), team:pick().map(m => m.id), lastProbeAt, karne:{ models:Object.keys(karne).length, benched:Object.entries(karne).filter(([, v]) => v?.bench).map(([k]) => k) } }; }
  return { probe, healthy, pick, decide, quick, poll, status, assignSeats, setRank };
}
module.exports = { nextPacificMidnight, DAILY_POOL, COMMITTEE_VERSION, family, provider, PROBE_SYSTEM, validProbe, createCommittee, PROVIDER_LIMITS, limitOf, quotaOf, memberKey, scorecard, board, pickRouterExtras, ROUTER_NOT_TEXT, GONE_RE, isGone, unusableWhy, PROVIDER_CAP };
