'use strict';
// R2544.296: deterministic observations only. No order, gate, probability or paid call.
const TF = { '1m': 60000, '3m': 180000, '5m': 300000 };
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const age = (at, now) => num(at) !== null && at > 0 && at <= now ? now - at : null;
const fresh = (at, now, max) => age(at, now) !== null && age(at, now) <= max;

function structure(frames, now) {
  return Object.fromEntries(Object.entries(TF).map(([tf, ms]) => {
    const observedAt = frames?.observations?.[tf]?.observedAt;
    const expected = Math.floor(now / ms) * ms - 1;
    const rows = (Array.isArray(frames?.[tf]) ? frames[tf] : []).filter(c =>
      c && num(c.closeTime) !== null && c.closeTime < now &&
      ['open', 'high', 'low', 'close'].every(k => num(c[k]) !== null && c[k] > 0) &&
      c.low <= Math.min(c.open, c.close) && c.high >= Math.max(c.open, c.close))
      .sort((a, b) => a.closeTime - b.closeTime);
    const last = rows.at(-1), previous = rows.at(-2);
    const valid = fresh(observedAt, now, 10000) && last?.closeTime === expected &&
      previous?.closeTime === expected - ms;
    if (!valid) return [tf, { valid: false, state: 'UNKNOWN', reason: 'MISSING_STALE_OR_NONCONTIGUOUS_CLOSED_BARS', lastClosedAt: last?.closeTime ?? null, expected, observedAt: num(observedAt) }];
    // Break/rejection of a prior CLOSED bar, not a proven trend or a forming pattern.
    const states = [];
    if (last.close > previous.high) states.push('BREAK_UP');
    if (last.close < previous.low) states.push('BREAK_DOWN');
    if (last.low < previous.low && last.close > previous.low) states.push('LOW_SWEEP_RECLAIM');
    if (last.high > previous.high && last.close < previous.high) states.push('HIGH_SWEEP_REJECT');
    return [tf, { valid: true, state: states[0] || 'INSIDE_PRIOR_RANGE', observations: states,
      observedAt, lastClosedAt: last.closeTime, referenceAt: previous.closeTime,
      referenceHigh: previous.high, referenceLow: previous.low, high: last.high, low: last.low, close: last.close }];
  }));
}

function createKartalGoz() {
  const history = new Map();
  return function observe({ symbol, now, rank = null, tier = null, stream = null, frames = null } = {}) {
    const theses = { LONG: { support: [], oppose: [] }, SHORT: { support: [], oppose: [] } };
    const add = (side, label) => { theses[side].support.push(label); theses[side === 'LONG' ? 'SHORT' : 'LONG'].oppose.push(label); };
    const spread = num(stream?.spreadBps);
    const tradeAt = num(stream?.cvdAsOf);
    const identityValid = !stream?.symbol || stream.symbol === symbol;
    const quoteFresh = identityValid && stream?.available === true && fresh(stream?.asOf, now, 5000) && fresh(stream?.bookAsOf, now, 5000);
    const tradeFresh = identityValid && fresh(tradeAt, now, 5000);
    const windows = {};
    for (const [key, ms] of [['30s', 30000], ['120s', 120000]]) {
      const w = stream?.orderFlow?.windows?.[key];
      const buyRatio = num(w?.buyRatio), moveBps = num(w?.priceMoveBps), trades = num(w?.trades), coverageMs = num(w?.coverageMs);
      const valid = quoteFresh && tradeFresh && spread !== null && spread >= 0 &&
        buyRatio !== null && buyRatio >= 0 && buyRatio <= 1 && moveBps !== null &&
        trades > 0 && coverageMs >= ms * .8 && coverageMs <= ms;
      let state = 'UNKNOWN';
      if (valid) {
        if (buyRatio >= .6) state = moveBps > spread ? 'BUY_PRICE_PROGRESS' : moveBps < -spread ? 'BUY_PRESSURE_PRICE_DOWN' : 'BUY_PRESSURE_WITHOUT_PROGRESS';
        else if (buyRatio <= .4) state = moveBps < -spread ? 'SELL_PRICE_PROGRESS' : moveBps > spread ? 'SELL_PRESSURE_PRICE_UP' : 'SELL_PRESSURE_WITHOUT_PROGRESS';
        else state = 'BALANCED_PRESSURE';
        if (['BUY_PRICE_PROGRESS', 'SELL_PRESSURE_PRICE_UP', 'SELL_PRESSURE_WITHOUT_PROGRESS'].includes(state)) add('LONG', key + ':' + state);
        if (['SELL_PRICE_PROGRESS', 'BUY_PRESSURE_PRICE_DOWN', 'BUY_PRESSURE_WITHOUT_PROGRESS'].includes(state)) add('SHORT', key + ':' + state);
      }
      windows[key] = { valid, state, reason: valid ? null : 'MISSING_STALE_OR_PARTIAL_FLOW', tradeAt, quoteAt: num(stream?.bookAsOf),
        buyRatio, moveBps, trades, coverageMs, spreadBps: spread, buyQuote: num(w?.buyQuote), sellQuote: num(w?.sellQuote) };
    }
    const chart = structure(frames, now);
    for (const [tf, c] of Object.entries(chart)) if (c.valid) for (const label of c.observations) {
      add(['BREAK_UP', 'LOW_SWEEP_RECLAIM'].includes(label) ? 'LONG' : 'SHORT', tf + ':' + label);
    }
    const key = typeof symbol === 'string' && symbol.length <= 32 ? symbol : null;
    const prior = key ? history.get(key) : null;
    let samples = prior && now >= prior.at && now - prior.at <= 120000 ? prior.samples.slice() : [];
    const current = windows['30s'];
    if (!current.valid || (samples.length && tradeAt < samples.at(-1).tradeAt)) samples = [];
    else if (key && (!samples.length || tradeAt > samples.at(-1).tradeAt)) {
      samples.push({ at: now, tradeAt, state: current.state }); samples = samples.slice(-3);
    }
    if (key) {
      history.delete(key); history.set(key, { at: now, samples });
      while (history.size > 64) history.delete(history.keys().next().value);
    }
    let transition = 'NOT_ESTABLISHED';
    if (samples.length >= 2) {
      const a = samples.at(-2).state, b = samples.at(-1).state;
      if (a === 'SELL_PRESSURE_WITHOUT_PROGRESS' && b === 'BUY_PRICE_PROGRESS') transition = 'SELL_RESISTED_THEN_BUY_PROGRESS';
      if (a === 'BUY_PRESSURE_WITHOUT_PROGRESS' && b === 'SELL_PRICE_PROGRESS') transition = 'BUY_RESISTED_THEN_SELL_PROGRESS';
    }
    const l2 = stream?.localL2, l2Age = num(l2?.ageMs);
    const l2Valid = quoteFresh && l2?.available === true && l2?.sequenceHealthy === true && l2Age !== null && l2Age >= 0 && l2Age <= 5000;
    const liq = stream?.observedLiquidations;
    return { version: 'KARTAL_GOZ_V1', symbol: key, at: now, authority: 'EVIDENCE_ONLY_JEV_FINAL', canVeto: false, canExecute: false, canSize: false,
      participantIntent: 'UNKNOWN', universe: { rank: num(rank), tier: typeof tier === 'string' ? tier : null, rankIsDirection: false },
      calibration: { status: 'DESCRIPTIVE_HEURISTICS_NOT_VALIDATED_EDGE', pressureRatio: [.4, .6], progressFloor: 'CURRENT_SPREAD_BPS', minimumCoverage: .8, maximumAgeMs: 5000 },
      windows, structure: chart, theses,
      sequence: { samples, transition, semantics: 'ORDERED_OVERLAPPING_WINDOW_OBSERVATIONS_NOT_INDEPENDENT_EVENTS' },
      displayedLiquidity: { valid: l2Valid, ageMs: l2Age, sequenceHealthy: l2?.sequenceHealthy === true,
        pulls: l2Valid ? l2?.liquidityPull?.side ?? null : null, replenishment: l2Valid ? l2?.replenishment?.side ?? null : null,
        semantics: 'DISPLAYED_CHANGES_NOT_EXECUTED_TRADES_OR_PROOF_OF_SPOOFING' },
      liquidations: { available: liq?.available === true, asOf: num(liq?.asOf), ageMs: age(liq?.asOf, now),
        count: num(liq?.count), longQuote: num(liq?.longLiquidatedQuote), shortQuote: num(liq?.shortLiquidatedQuote), coverageMs: num(liq?.coverageMs),
        semantics: 'OBSERVED_PRINTS_ONLY_NO_NEW_PARTICIPANT_OR_CONTINUATION_INFERENCE' },
      interpretation: 'Pressure without progress is an absorption hypothesis, not a reversal instruction. Compare both theses, reference levels and full source chart/flow. Missing data is unknown. Rank and 24h gain never determine side.' };
  };
}
module.exports = { createKartalGoz };
