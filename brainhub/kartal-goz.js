'use strict';
// R2544.296: deterministic observations only. No order, gate, probability or paid call.
const TF = { '1m': 60000, '3m': 180000, '5m': 300000 };
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const age = (at, now) => num(at) !== null && at > 0 && at <= now ? now - at : null;
const FLOW_WINDOW_MAX_AGE_MS = 3000;
const FLOW_WINDOW_MIN_TRADES = 5;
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
  return function observe({ symbol, now, rank = null, tier = null, stream = null, frames = null, deriv = null, verifiedBook = null, tickSize = null } = {}) {
    const theses = { LONG: { support: [], oppose: [] }, SHORT: { support: [], oppose: [] } };
    const add = (side, label) => { theses[side].support.push(label); theses[side === 'LONG' ? 'SHORT' : 'LONG'].oppose.push(label); };
    const tradeAt = num(stream?.cvdAsOf);
    const identityValid = !stream?.symbol || stream.symbol === symbol;
    const nativeFresh = identityValid && stream?.available === true && fresh(stream?.asOf, now, 5000) && fresh(stream?.bookAsOf, now, 5000);
    // R301: use real exchange clocks only. A fresh quote does not repair trade
    // coverage, replace a missing trade, or make an old bookTicker series fresh.
    const validPair = q => num(q?.bid)>0 && num(q?.ask)>q.bid;
    const l2qSrc = stream?.localL2;
    const l2qAge = age(l2qSrc?.lastEventAt, now);
    const l2qValid = identityValid && l2qSrc?.available === true && l2qSrc.sequenceHealthy === true && l2qAge !== null && l2qAge <= 5000;
    const dq = stream?.depthQuote;
    const depthOk = identityValid && dq?.source==='WS_DEPTH20' && dq.at===stream.depthAsOf && fresh(dq.at,now,5000) && validPair(dq);
    const l2q = l2qValid && l2qSrc?.topQuote && fresh(l2qSrc.topQuote.exchangeAt, now, 3000) && validPair(l2qSrc.topQuote) ? l2qSrc.topQuote : null;
    const restOk = identityValid && verifiedBook?.symbol===symbol && validPair(verifiedBook)
      && fresh(verifiedBook.exchangeAt,now,5000) && fresh(verifiedBook.receivedAt,now,5000);
    const fallback = !nativeFresh && (
      (restOk && (!depthOk || verifiedBook.exchangeAt >= dq.at) && (!l2q || verifiedBook.exchangeAt >= l2q.exchangeAt)) ? verifiedBook
        : (l2q && (!depthOk || l2q.exchangeAt >= dq.at)) ? l2q
          : depthOk ? dq : null
    );
    const quoteFresh = nativeFresh || !!fallback;
    const quoteSource = nativeFresh ? 'WS_BOOKTICKER' : !fallback ? 'UNAVAILABLE' : fallback === dq ? 'WS_DEPTH20' : fallback === l2q ? 'WS_LOCAL_L2' : 'REST_BOOK';
    const quoteAt = fallback ? (fallback === dq ? dq.at : fallback.exchangeAt) : num(stream?.bookAsOf);
    const spread = fallback ? (fallback.ask-fallback.bid)*20000/(fallback.ask+fallback.bid) : num(stream?.spreadBps);
    const tradeFresh = identityValid && fresh(tradeAt, now, 5000);
    const flowWindowTradeFresh = identityValid && fresh(tradeAt, now, FLOW_WINDOW_MAX_AGE_MS);
    const windows = {};
    for (const [key, ms] of [['30s', 30000], ['120s', 120000]]) {
      const w = stream?.orderFlow?.windows?.[key];
      const rawBuyRatio = num(w?.buyRatio), moveBps = num(w?.priceMoveBps), trades = num(w?.trades), coverageMs = num(w?.coverageMs);
      const valid = quoteFresh && flowWindowTradeFresh && spread !== null && spread >= 0 &&
        rawBuyRatio !== null && rawBuyRatio >= 0 && rawBuyRatio <= 1 && moveBps !== null &&
        trades !== null && trades >= FLOW_WINDOW_MIN_TRADES && coverageMs !== null && coverageMs >= ms * .8 && coverageMs <= ms;
      const buyRatio = valid ? rawBuyRatio : null;
      const reason = valid ? null
        : (!identityValid ? 'SYMBOL_MISMATCH'
          : (!quoteFresh ? 'QUOTE_STALE'
            : (!flowWindowTradeFresh ? 'STALE_OR_MISSING_LAST_TRADE_GT_3S'
              : (!(trades !== null && trades >= FLOW_WINDOW_MIN_TRADES) ? 'INSUFFICIENT_TRADES_LT_5'
                : (!(coverageMs !== null && coverageMs >= ms * .8 && coverageMs <= ms) ? 'INSUFFICIENT_COVERAGE'
                  : 'MISSING_STALE_OR_PARTIAL_FLOW')))));
      let state = 'UNKNOWN';
      if (valid) {
        if (buyRatio >= .6) state = moveBps > spread ? 'BUY_PRICE_PROGRESS' : moveBps < -spread ? 'BUY_PRESSURE_PRICE_DOWN' : 'BUY_PRESSURE_WITHOUT_PROGRESS';
        else if (buyRatio <= .4) state = moveBps < -spread ? 'SELL_PRICE_PROGRESS' : moveBps > spread ? 'SELL_PRESSURE_PRICE_UP' : 'SELL_PRESSURE_WITHOUT_PROGRESS';
        else state = 'BALANCED_PRESSURE';
        if(state==='BUY_PRICE_PROGRESS')add('LONG',key+':'+state);
        if(state==='SELL_PRICE_PROGRESS')add('SHORT',key+':'+state);
        // Pressure without progress stays in windows. A price divergence alone is not executed absorption.
      }
      windows[key] = { valid, state, reason, tradeAt, sourceAt: tradeAt, ageMs: age(tradeAt, now), quoteAt, quoteAgeMs: age(quoteAt, now), quoteSource,
        buyRatio, rawBuyRatio, countsAsConfirmation: valid, moveBps, trades, coverageMs, spreadBps: spread, buyQuote: num(w?.buyQuote), sellQuote: num(w?.sellQuote) };
    }
    // R2544.345 Item 2: separate executed trade tape vs book mid-price response E = dir * deltaMidBps / max(spreadBps, tickBps)
    const midNow = nativeFresh
      ? (num(stream?.bid) > 0 && num(stream?.ask) > num(stream?.bid) ? (num(stream.bid) + num(stream.ask)) / 2 : null)
      : (fallback ? (fallback.bid + fallback.ask) / 2 : null);
    const tickPx = num(tickSize) > 0 ? num(tickSize) : null;
    const tickBps = tickPx !== null && midNow > 0 ? Math.round((tickPx / midNow) * 10000 * 1000) / 1000 : null;
    const denomBpsRaw = quoteFresh && spread !== null && spread >= 0 ? Math.max(spread, tickBps ?? 0) : null;
    const denomBps = denomBpsRaw !== null && denomBpsRaw > 0 ? Math.round(denomBpsRaw * 1000) / 1000 : null;
    const absWindows = {};
    for (const [key, ms] of [['30s', 30000], ['120s', 120000]]) {
      const ww = windows[key];
      const rawW = stream?.orderFlow?.windows?.[key];
      const bq = num(ww?.buyQuote), sq = num(ww?.sellQuote);
      const grossQ = bq !== null && sq !== null && bq >= 0 && sq >= 0 ? Math.round((bq + sq) * 100) / 100 : null;
      const covOk = num(ww?.coverageMs) !== null && ww.coverageMs >= ms * 0.8 && ww.coverageMs <= ms;
      const imbalanceF = flowWindowTradeFresh && num(ww?.trades) >= FLOW_WINDOW_MIN_TRADES && covOk && grossQ !== null && grossQ > 0
        ? Math.round(((bq - sq) / grossQ) * 10000) / 10000 : null;
      const ofiWin = stream?.level1Ofi?.windows?.[key];
      const expMidWin = stream?.midWindows?.[key];
      const ofiMidValid = Boolean(nativeFresh && ofiWin?.available === true && num(ofiWin.coverageMs) >= ms * 0.8 && num(ofiWin.coverageMs) <= ms && num(ofiWin.priceMoveBps) !== null);
      const expMidValid = Boolean(quoteFresh && expMidWin?.midSource === 'BOOK_MID' && num(expMidWin.coverageMs) >= ms * 0.8 && num(expMidWin.coverageMs) <= ms && num(expMidWin.deltaMidBps) !== null);
      const deltaMidBps = expMidValid ? num(expMidWin.deltaMidBps) : (ofiMidValid ? num(ofiWin.priceMoveBps) : null);
      const midSource = expMidValid ? 'BOOK_MID' : (ofiMidValid ? 'WS_BOOKTICKER_MID' : 'UNAVAILABLE');
      const responseE = imbalanceF !== null && deltaMidBps !== null && denomBps !== null && denomBps > 0
        ? { LONG: Math.round((deltaMidBps / denomBps) * 10000) / 10000, SHORT: Math.round((-deltaMidBps / denomBps) * 10000) / 10000 }
        : { LONG: null, SHORT: null };
      const minTr = key === '30s' ? 10 : 25;
      const minGross = key === '30s' ? 1000 : 2500;
      const reliable = Boolean(flowWindowTradeFresh && imbalanceF !== null && num(ww?.trades) >= minTr && grossQ !== null && grossQ >= minGross && quoteFresh && deltaMidBps !== null && denomBps !== null);
      absWindows[key] = {
        buyQuote: bq, sellQuote: sq, grossQuote: grossQ, imbalanceF,
        executedPriceMoveBps: flowWindowTradeFresh && covOk ? num(rawW?.priceMoveBps) : null,
        deltaMidBps, midSource, midPriceNow: midNow,
        spreadBps: quoteFresh ? spread : null, tickBps, denomBps,
        responseE, coverageMs: num(ww?.coverageMs), trades: num(ww?.trades),
        lastTradeAgeMs: age(tradeAt, now), reliable,
        state: ww?.state ?? 'UNKNOWN'
      };
    }
    const s30 = windows['30s'].state, s120 = windows['120s'].state;
    let absRegime = 'INSUFFICIENT_OR_STALE_DATA';
    if (windows['30s'].valid && windows['120s'].valid) {
      if (s120 === 'SELL_PRICE_PROGRESS' && s30 === 'SELL_PRESSURE_WITHOUT_PROGRESS') absRegime = 'SELL_CONTINUES_120S_DECELERATING_OR_ABSORBED_30S';
      else if (s120 === 'BUY_PRICE_PROGRESS' && s30 === 'BUY_PRESSURE_WITHOUT_PROGRESS') absRegime = 'BUY_CONTINUES_120S_DECELERATING_OR_ABSORBED_30S';
      else if (s120 === 'SELL_PRICE_PROGRESS' && s30 === 'SELL_PRICE_PROGRESS') absRegime = 'ALIGNED_SELL_PROGRESS';
      else if (s120 === 'BUY_PRICE_PROGRESS' && s30 === 'BUY_PRICE_PROGRESS') absRegime = 'ALIGNED_BUY_PROGRESS';
      else if (s120 === 'SELL_PRESSURE_WITHOUT_PROGRESS' && s30 === 'SELL_PRESSURE_WITHOUT_PROGRESS') absRegime = 'PASSIVE_SELL_ABSORPTION_BOTH_WINDOWS';
      else if (s120 === 'BUY_PRESSURE_WITHOUT_PROGRESS' && s30 === 'BUY_PRESSURE_WITHOUT_PROGRESS') absRegime = 'PASSIVE_BUY_ABSORPTION_BOTH_WINDOWS';
      else if (s120 === 'BALANCED_PRESSURE' && s30 === 'BALANCED_PRESSURE') absRegime = 'GENUINELY_NEUTRAL_FLOW';
      else if ((s120 === 'SELL_PRESSURE_PRICE_UP' || s30 === 'SELL_PRESSURE_PRICE_UP') && s120 !== 'SELL_PRICE_PROGRESS' && s30 !== 'SELL_PRICE_PROGRESS') absRegime = 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP';
      else if ((s120 === 'BUY_PRESSURE_PRICE_DOWN' || s30 === 'BUY_PRESSURE_PRICE_DOWN') && s120 !== 'BUY_PRICE_PROGRESS' && s30 !== 'BUY_PRICE_PROGRESS') absRegime = 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN';
      else absRegime = 'MIXED_HORIZONS';
    }
    const l2Pre = stream?.localL2, l2AgePre = num(l2Pre?.ageMs);
    const l2FreshRefill = quoteFresh && l2Pre?.available === true && l2Pre?.sequenceHealthy === true && l2AgePre !== null && l2AgePre >= 0 && l2AgePre <= 1000;
    const l2BidRefill = Boolean(l2FreshRefill && l2Pre?.replenishment?.side === 'BID');
    const l2AskRefill = Boolean(l2FreshRefill && l2Pre?.replenishment?.side === 'ASK');
    const shortTrapWins = [], longTrapWins = [];
    for (const k of ['30s', '120s']) {
      const wk = windows[k];
      if (!wk?.valid) continue;
      if (wk.state === 'SELL_PRESSURE_PRICE_UP' || (wk.state === 'SELL_PRESSURE_WITHOUT_PROGRESS' && l2BidRefill)) shortTrapWins.push(k);
      if (wk.state === 'BUY_PRESSURE_PRICE_DOWN' || (wk.state === 'BUY_PRESSURE_WITHOUT_PROGRESS' && l2AskRefill)) longTrapWins.push(k);
    }
    const shortRebound = ['30s', '120s'].some(k => windows[k]?.valid && windows[k].state === 'SELL_PRESSURE_PRICE_UP');
    const longDrop = ['30s', '120s'].some(k => windows[k]?.valid && windows[k].state === 'BUY_PRESSURE_PRICE_DOWN');
    const advisoryTrap = {
      advisoryOnly: true,
      canVeto: false,
      canExecute: false,
      SHORT: {
        active: shortTrapWins.length > 0,
        windows: shortTrapWins,
        priceReboundAgainstSell: shortRebound,
        l2BidReplenished: l2BidRefill,
        classification: shortRebound
          ? (l2BidRefill ? 'SELL_ABSORPTION_REBOUND_WITH_BID_REFILL' : 'SELL_PRESSURE_PRICE_UP_HYPOTHESIS')
          : (shortTrapWins.length ? 'STALLED_SELL_WITH_BID_REFILL' : 'NONE')
      },
      LONG: {
        active: longTrapWins.length > 0,
        windows: longTrapWins,
        priceDropAgainstBuy: longDrop,
        l2AskReplenished: l2AskRefill,
        classification: longDrop
          ? (l2AskRefill ? 'BUY_ABSORPTION_DROP_WITH_ASK_REFILL' : 'BUY_PRESSURE_PRICE_DOWN_HYPOTHESIS')
          : (longTrapWins.length ? 'STALLED_BUY_WITH_ASK_REFILL' : 'NONE')
      }
    };
    const passiveAbsorption = {
      windows: absWindows,
      advisoryTrap,
      horizonComparison: {
        long120sState: s120,
        short30sState: s30,
        regime: absRegime,
        hypotheses: {
          continuation: s120 === 'SELL_PRICE_PROGRESS' ? '120s sell pressure achieved downward displacement' : (s120 === 'BUY_PRICE_PROGRESS' ? '120s buy pressure achieved upward displacement' : null),
          absorption: s30 === 'SELL_PRESSURE_WITHOUT_PROGRESS' ? '30s sell imbalance (F<0) produced <1 spread progress (possible passive bid absorption or pause)' : (s30 === 'BUY_PRESSURE_WITHOUT_PROGRESS' ? '30s buy imbalance (F>0) produced <1 spread progress (possible passive ask absorption or pause)' : null),
          adverseAbsorption: shortRebound
            ? 'Aggressive sell flow coincided with upward price move (possible passive bid absorption / short trap; intent unprovable)'
            : (longDrop ? 'Aggressive buy flow coincided with downward price move (possible passive ask absorption / long trap; intent unprovable)' : null)
        },
        participantIntent: 'UNKNOWN_UNPROVABLE'
      },
      semantics: 'F=(buy-sell)/(buy+sell); E=dir*deltaMidBps/max(spreadBps,tickBps); book mid never substituted by last trade price'
    };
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
    if(l2Valid&&l2Age<=1000){
      const refill=l2?.replenishment?.side;
      for(const key of ['30s','120s']){
        const w=windows[key];
        if(!w?.valid)continue;
        if(w.state==='SELL_PRESSURE_PRICE_UP'&&refill==='BID')add('LONG',key+':'+w.state+':BID_REFILL');
        if(w.state==='BUY_PRESSURE_PRICE_DOWN'&&refill==='ASK')add('SHORT',key+':'+w.state+':ASK_REFILL');
      }
    }
    const liq = stream?.observedLiquidations;
    // Sub-minute (second-level) flow + Cont-Kukanov-Stoikov (2014) Level-1 OFI
    const readSubFlow = (k, ms) => {
      const w = stream?.orderFlow?.windows?.[k];
      const br = num(w?.buyRatio), mb = num(w?.priceMoveBps), tr = num(w?.trades), cov = num(w?.coverageMs);
      const ok = quoteFresh && tradeFresh && br !== null && br >= 0 && br <= 1 && mb !== null && tr > 0 && cov >= ms * .5;
      return { valid: ok, buyRatio: br, moveBps: mb, trades: tr, coverageMs: cov };
    };
    const readOfi = (k) => {
      const o = stream?.level1Ofi?.windows?.[k];
      const v = nativeFresh && o?.available === true && o.transitions>=2 && o.coverageMs>=parseInt(k,10)*500 ? num(o?.normalizedOfi) : null;
      return v !== null && v >= -1 && v <= 1 ? v : null;
    };
    const native5 = readOfi('5s');
    // Check the last observation against the same aligned exchange window as
    // bookTickerFlowStats. Independently reject a cached local snapshot.
    const sampled = depthOk && fresh(dq.sampledAt,now,1000) && num(dq.windowEnd)!==null
      && fresh(dq.at,dq.windowEnd,1000) && dq.ofi5s?.available===true
      && dq.ofi5s.transitions>=2 && dq.ofi5s.coverageMs>=2500 && dq.ofi5s.coverageMs<=5000
      && num(dq.ofi5s.normalizedOfi)!==null && Math.abs(dq.ofi5s.normalizedOfi)<=1 ? dq.ofi5s : null;
    const l2Seq5 = l2Valid && num(l2?.transitions5s)>=2 && num(l2?.coverageMs5s)>=2500 && num(l2?.coverageMs5s)<=5000
      && num(l2?.multiLevelOfi5s)!==null && Math.abs(l2.multiLevelOfi5s)<=1 ? l2.multiLevelOfi5s : null;
    const useSample = native5===null && !!sampled;
    const useLocalL2 = native5===null && !useSample && l2Seq5!==null;
    const ofiSource = useSample ? 'WS_DEPTH20' : native5!==null ? 'WS_BOOKTICKER' : useLocalL2 ? 'WS_LOCAL_L2' : 'UNAVAILABLE';
    const selected5 = useSample ? sampled : nativeFresh ? stream?.level1Ofi?.windows?.['5s'] : null;
    const ofi5s = useSample ? sampled.normalizedOfi : native5!==null ? native5 : l2Seq5;
    const ofi15s = readOfi('15s'), ofi30s = readOfi('30s');
    const ofiValid = ofi5s !== null || ofi15s !== null;
    const ofiReason = ofiValid ? null : (!identityValid ? 'SYMBOL_MISMATCH' : !stream ? 'STREAM_UNAVAILABLE' : !quoteFresh ? 'QUOTE_STALE' : 'OFI_INSUFFICIENT_SEQUENTIAL_UPDATES');
    if (ofi5s !== null && ofi15s !== null) {
      if (ofi5s >= 0.45 && ofi15s >= 0.30) add('LONG', '5s_15s:L1_OFI_BUY_PRESSURE');
      else if (ofi5s <= -0.45 && ofi15s <= -0.30) add('SHORT', '5s_15s:L1_OFI_SELL_PRESSURE');
    }
    const subMinute = {
      flow5s: readSubFlow('5s', 5000),
      flow15s: readSubFlow('15s', 15000),
      l1Ofi: {
        valid: ofiValid, reason: ofiReason, ofi5s, ofi15s, ofi30s,
        ofiSource, queueImb5s: num(selected5?.queueImbalanceCurrent),
        micropriceBps5s: num(selected5?.micropriceBps),
        semantics: 'CKS_2014_LEVEL1_OFI_NORMALIZED_MINUS1_TO_PLUS1'
      }
    };
    // Kyle's Lambda (1985): trade-clock only (does not fail if L1 quote is quiet >5s, e.g. JOEUSDT)
    const w30 = windows['30s'];
    const rawW30 = stream?.orderFlow?.windows?.['30s'];
    const tBuyQ = num(w30.buyQuote ?? rawW30?.buyQuote), tSellQ = num(w30.sellQuote ?? rawW30?.sellQuote);
    const tMove30 = num(w30.moveBps ?? rawW30?.priceMoveBps), tCov30 = num(w30.coverageMs ?? rawW30?.coverageMs), tCnt30 = num(w30.trades ?? rawW30?.trades);
    const trade30Usable = identityValid && tradeFresh &&
      tBuyQ !== null && tBuyQ>=0 && tSellQ !== null && tSellQ>=0 && tMove30 !== null && tCnt30 >= 5 && tCov30 >= 15000 && tCov30<=30000;
    let kyleLambda = { valid: false, lambda30s: null, netFlowUsd: null, grossFlowUsd: null, pressureSide: null, regime: 'UNKNOWN', quoteFresh, semantics: 'KYLE_1985_BPS_PER_1K_NET_FLOW' };
    if (trade30Usable) {
      const netUsd = tBuyQ - tSellQ;
      const grossUsd = tBuyQ + tSellQ;
      const netK = Math.abs(netUsd) / 1000;
      const grossK = grossUsd / 1000;
      const absMove = Math.abs(tMove30);
      const lam = grossK >= 5 && netK>=1 ? Math.round((absMove / netK) * 10000) / 10000 : null;
      const pSide = netUsd > 0 ? 'BUY' : netUsd < 0 ? 'SELL' : null;
      let regime = lam===null?'UNKNOWN':'NORMAL_IMPACT';
      if (lam !== null && quoteFresh && spread!==null && netK >= 10 && absMove <= Math.max(spread || 0, 2) && lam <= 0.15) regime = 'ABSORPTION_CONFIRMED';
      else if (lam !== null && absMove >= Math.max(quoteFresh?(spread || 0)*3:0,12) && lam >= 1.5) regime = 'THIN_BOOK_IMPULSE';
      kyleLambda = { valid: lam !== null, lambda30s: lam, netFlowUsd: Math.round(netUsd), grossFlowUsd: Math.round(grossUsd), pressureSide: pSide, regime, quoteFresh, semantics: 'KYLE_1985_BPS_PER_1K_NET_FLOW' };
    }
    // 1) VPIN-style volume toxicity + sub-minute burst intensity (Easley, Lopez de Prado & O'Hara 2012)
    const raw5 = stream?.orderFlow?.windows?.['5s'], raw15 = stream?.orderFlow?.windows?.['15s'];
    const bq5 = num(raw5?.buyQuote), sq5 = num(raw5?.sellQuote), bq15 = num(raw15?.buyQuote), sq15 = num(raw15?.sellQuote);
    const v5 = bq5 !== null && sq5 !== null ? bq5 + sq5 : null;
    const v15 = bq15 !== null && sq15 !== null ? bq15 + sq15 : null;
    const v30 = tBuyQ !== null && tSellQ !== null ? tBuyQ + tSellQ : null;
    const cov15 = num(raw15?.coverageMs), tr15 = num(raw15?.trades);
    const vpinValid = identityValid && stream?.available === true && tradeFresh && v15 > 0 && tr15 >= 3 && cov15 >= 7500;
    const vpin15s = vpinValid ? Math.round((Math.abs(bq15 - sq15) / v15) * 10000) / 10000 : null;
    const vpinSide = vpinValid ? (bq15 > sq15 ? 'BUY' : sq15 > bq15 ? 'SELL' : null) : null;
    // Compare separate windows. Require usable coverage of both and a positive baseline.
    const burstIntensity = vpinValid && trade30Usable && tCov30>=24000 && v5!==null && v5>=0 &&
      raw5.trades>=2 && raw5.coverageMs>=2500 && raw5.coverageMs<=5000 && v30>v5 && v15>=v5 && v30>=v15
      ? Math.round((v5/5)/((v30-v5)/25)*100)/100 : null;
    const toxicBurst = vpinValid && vpin15s >= 0.65 && burstIntensity !== null && burstIntensity >= 2.5;
    if (toxicBurst && vpinSide) add(vpinSide === 'BUY' ? 'LONG' : 'SHORT', '5s_15s:VPIN_TOXIC_BURST_' + vpinSide);
    const vpinBurst = {
      valid: vpinValid, vpin15s, burstIntensity, toxicBurst, pressureSide: vpinSide,
      semantics: 'EASLEY_LOPEZ_DE_PRADO_2012_VOLUME_TOXICITY_PROXY'
    };
    // 2) Multi-level book (L1-OFI vs 20-level depth20Imbalance + Stoikov 2018 microprice)
    const depth20Imb = identityValid && quoteFresh
      ? (fresh(stream?.depthAsOf,now,5000) ? num(stream?.depth20Imbalance) : (l2Valid ? num(l2?.depthImbalance) : null))
      : null;
    const micro5Bps = subMinute.l1Ofi.micropriceBps5s;
    let bookAlignment = 'UNKNOWN';
    if (ofi5s !== null && depth20Imb !== null) {
      if ((ofi5s >= 0.45 && depth20Imb <= -0.25) || (ofi5s <= -0.45 && depth20Imb >= 0.25)) bookAlignment = 'L1_L20_DIVERGENCE';
      else if (ofi5s >= 0.30 && depth20Imb >= 0.25 && (micro5Bps !== null && micro5Bps >= 1.0)) { bookAlignment = 'ML_OFI_ALIGNED_LONG'; add('LONG', 'L1_L20:ML_OFI_ALIGNED'); }
      else if (ofi5s <= -0.30 && depth20Imb <= -0.25 && (micro5Bps !== null && micro5Bps <= -1.0)) { bookAlignment = 'ML_OFI_ALIGNED_SHORT'; add('SHORT', 'L1_L20:ML_OFI_ALIGNED'); }
      else bookAlignment = 'BALANCED';
    }
    const mlValid = ofi5s !== null && depth20Imb !== null;
    const mlReason = mlValid ? null : (
      !identityValid ? 'SYMBOL_MISMATCH'
      : !stream ? 'STREAM_UNAVAILABLE'
      : !quoteFresh ? 'QUOTE_STALE'
      : depth20Imb === null ? 'DEPTH20_MISSING_OR_STALE'
      : 'OFI_INSUFFICIENT_SEQUENTIAL_UPDATES'
    );
    const multiLevelBook = {
      valid: mlValid, reason: mlReason, ofiSource,
      ...(useSample ? {sampledBest:true,depthAt:dq.at,coverageMs:sampled.coverageMs,transitions:sampled.transitions} : {}),
      ...(useLocalL2 ? {sampledLocalL2:true,depthAt:num(l2?.lastEventAt),coverageMs:l2.coverageMs5s,transitions:l2.transitions5s} : {}),
      ofi5s, depth20Imbalance: depth20Imb, micropriceBps5s: micro5Bps, alignment: bookAlignment,
      semantics: 'STOIKOV_2018_MICROPRICE_AND_ML_OFI_DIVERGENCE'
    };
    // 3) Perpetual OI + Funding + Liquidation Regime (Ackerer, Hugonnier & Jermann 2024/2026)
    const derivFresh=deriv?.available===true && deriv.symbol===symbol && fresh(deriv.asOf,now,60000);
    const oiDelta5mPct=derivFresh && fresh(deriv.bucketTimes?.oiDelta5m,now,600000)
      ?num(deriv.oi?.delta5mPct??deriv.oiDelta5mPct):null;
    const rawFund = num(deriv?.funding?.ratePct);
    const fundingRatePct = derivFresh && fresh(deriv.funding?.time,now,120000)
      ? (rawFund !== null ? rawFund : (num(deriv.fundingRate) !== null ? num(deriv.fundingRate)*100:null)):null;
    const markPx = num(deriv?.funding?.markPrice ?? deriv?.markPrice);
    const indexPx = num(deriv?.funding?.indexPrice ?? deriv?.indexPrice);
    const basisBps = fundingRatePct!==null && markPx > 0 && indexPx > 0 ? Math.round(((markPx - indexPx) / indexPx) * 100000) / 10 : null;
    const liqFresh=identityValid&&liq?.available===true&&fresh(liq.asOf,now,30000)&&liq.coverageMs>=30000;
    const liqShortQ = liqFresh?num(liq.shortLiquidatedQuote):null, liqLongQ = liqFresh?num(liq.longLiquidatedQuote):null;
    let derivRegime = 'UNKNOWN';
    if (oiDelta5mPct !== null && fundingRatePct !== null) {
      const flowUp = (ofi15s !== null && ofi15s >= 0.25) || (vpinSide === 'BUY' && vpinValid) || (w30.valid && w30.buyRatio !== null && w30.buyRatio >= 0.58);
      const flowDown = (ofi15s !== null && ofi15s <= -0.25) || (vpinSide === 'SELL' && vpinValid) || (w30.valid && w30.buyRatio !== null && w30.buyRatio <= 0.42);
      if(flowUp && flowDown) derivRegime='CONFLICT';
      else if (oiDelta5mPct >= 1.5 && fundingRatePct <= -0.02 && flowUp) { derivRegime = 'SHORT_SQUEEZE_FUEL'; add('LONG', 'DERIV:SHORT_SQUEEZE_FUEL'); }
      else if (oiDelta5mPct >= 1.5 && fundingRatePct >= 0.03 && flowDown) { derivRegime = 'LONG_SQUEEZE_FUEL'; add('SHORT', 'DERIV:LONG_SQUEEZE_FUEL'); }
      else if (oiDelta5mPct <= -1.0 && liqShortQ > liqLongQ && liqShortQ >= 5000) derivRegime = 'FORCED_SHORT_LIQ_EXHAUSTION';
      else if (oiDelta5mPct <= -1.0 && liqLongQ > liqShortQ && liqLongQ >= 5000) derivRegime = 'FORCED_LONG_LIQ_EXHAUSTION';
      else derivRegime='NEUTRAL';
    }
    const derivativesRegime = {
      valid: oiDelta5mPct !== null && fundingRatePct !== null, liqFresh,
      oiDelta5mPct, fundingRatePct, basisBps, regime: derivRegime,
      semantics: 'PERPETUAL_OI_FUNDING_LIQ_REGIME_ACKERER_2026'
    };
    // Symmetric runner continuation / profit-protection / exit-timing evidence for LONG & SHORT
    const buildRunnerSignal = (side) => {
      const isL = side === 'LONG';
      const reasons = [];
      const adverseOfi = ofi5s !== null && ofi15s !== null && (isL ? (ofi5s <= -0.50 && ofi15s <= -0.35) : (ofi5s >= 0.50 && ofi15s >= 0.35));
      const supportOfi = ofi5s !== null && ofi15s !== null && (isL ? (ofi5s >= 0.35 && ofi15s >= 0.25) : (ofi5s <= -0.35 && ofi15s <= -0.25));
      const adverseTrans = (isL && transition === 'BUY_RESISTED_THEN_SELL_PROGRESS') || (!isL && transition === 'SELL_RESISTED_THEN_BUY_PROGRESS');
      const adverseProg = w30.valid && ((isL && w30.state === 'SELL_PRICE_PROGRESS') || (!isL && w30.state === 'BUY_PRICE_PROGRESS'));
      const supportProg = w30.valid && ((isL && w30.state === 'BUY_PRICE_PROGRESS') || (!isL && w30.state === 'SELL_PRICE_PROGRESS'));
      const supportPull = l2Valid && ((isL && l2?.liquidityPull?.side === 'BID') || (!isL && l2?.liquidityPull?.side === 'ASK'));
      const absorbExhaust = kyleLambda.regime === 'ABSORPTION_CONFIRMED' && ((isL && kyleLambda.pressureSide === 'BUY') || (!isL && kyleLambda.pressureSide === 'SELL'));
      const liqExhaust = (isL && derivRegime === 'FORCED_SHORT_LIQ_EXHAUSTION') || (!isL && derivRegime === 'FORCED_LONG_LIQ_EXHAUSTION');
      const adverseVpinBurst = toxicBurst && ((isL && vpinSide === 'SELL') || (!isL && vpinSide === 'BUY'));
      const l1L20Trap = bookAlignment === 'L1_L20_DIVERGENCE' && ((isL && ofi5s >= 0.45) || (!isL && ofi5s <= -0.45));
      const adverseStruct = ['1m', '3m'].some(tf => chart[tf]?.valid && (chart[tf].observations || []).some(o => isL ? (o === 'BREAK_DOWN' || o === 'HIGH_SWEEP_REJECT') : (o === 'BREAK_UP' || o === 'LOW_SWEEP_RECLAIM')));
      if (adverseOfi) reasons.push('L1_OFI_ADVERSE_SURGE');
      if (adverseVpinBurst) reasons.push('VPIN_ADVERSE_BURST');
      if (adverseTrans) reasons.push('FLOW_RESISTED_REVERSAL');
      if (adverseProg && supportPull) reasons.push('ADVERSE_PROGRESS_WITH_WALL_PULL');
      if (absorbExhaust) reasons.push('KYLE_LAMBDA_ABSORPTION_EXHAUSTION');
      if (liqExhaust) reasons.push('FORCED_LIQ_OI_EXHAUSTION');
      if (l1L20Trap) reasons.push('L1_L20_HIDDEN_WALL_DIVERGENCE');
      if (adverseStruct) reasons.push('1M_3M_ADVERSE_SWEEP_OR_BREAK');
      let state = 'NEUTRAL';
      if (adverseOfi || adverseVpinBurst || adverseTrans || (adverseProg && supportPull)) state = 'TOXIC_REVERSAL_ALERT';
      else if (absorbExhaust || liqExhaust || l1L20Trap || (adverseStruct && supportPull)) state = 'ABSORPTION_EXHAUSTION';
      else if ((supportOfi || supportProg || bookAlignment === (isL ? 'ML_OFI_ALIGNED_LONG' : 'ML_OFI_ALIGNED_SHORT')) && !adverseStruct && !absorbExhaust && !liqExhaust && !supportPull) {
        state = 'STRONG_CONTINUATION';
        if (supportOfi) reasons.push('L1_OFI_ALIGNED');
        if (supportProg) reasons.push('30S_PRICE_PROGRESS_ALIGNED');
        if (bookAlignment.startsWith('ML_OFI_ALIGNED')) reasons.push(bookAlignment);
      }
      return { state, reasons, advisoryOnly: true };
    };
    const runnerExitEvidence = { LONG: buildRunnerSignal('LONG'), SHORT: buildRunnerSignal('SHORT') };
    return { version: 'KARTAL_GOZ_V1', symbol: key, at: now, flowAsOf: tradeAt, flowAgeMs: age(tradeAt, now), bookAsOf: quoteAt, bookAgeMs: age(quoteAt, now), authority: 'EVIDENCE_ONLY_JEV_FINAL', canVeto: false, canExecute: false, canSize: false,
      participantIntent: 'UNKNOWN', universe: { rank: num(rank), tier: typeof tier === 'string' ? tier : null, rankIsDirection: false },
      calibration: { status: 'DESCRIPTIVE_HEURISTICS_NOT_VALIDATED_EDGE', pressureRatio: [.4, .6], progressFloor: 'CURRENT_SPREAD_BPS', minimumCoverage: .8, maximumAgeMs: 5000 },
      windows, passiveAbsorption, subMinute, kyleLambda, vpinBurst, multiLevelBook, derivativesRegime, runnerExitEvidence, structure: chart, theses,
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
