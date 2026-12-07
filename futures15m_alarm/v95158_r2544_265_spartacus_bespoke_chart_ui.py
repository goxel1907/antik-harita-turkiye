"""R2544.265 APK 9.5.152: Fix BrainHub payload cap, restore bespoke SPARTACUS UI & embed exact Office callout chart."""
from pathlib import Path
import os
import re

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
CLIENT = J / 'BrainHubClient.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95158_R2544_265_SPARTACUS_BESPOKE_CHART_UI'


def replace(s, old, new):
    cnt = s.count(old)
    if cnt != 1:
        raise RuntimeError(f'{MARKER} anchor mismatch ({cnt}): {old[:120]}')
    return s.replace(old, new, 1)


def method_bounds(src, signature):
    start = src.find(signature)
    if start < 0:
        return None
    brace = src.find('{', start)
    if brace < 0:
        return None
    depth = 0
    ins = False
    inc = False
    esc = False
    lc = False
    bc = False
    i = brace
    nlen = len(src)
    while i < nlen:
        c = src[i]
        nxt = src[i + 1] if i + 1 < nlen else ''
        if lc:
            if c == '\n':
                lc = False
        elif bc:
            if c == '*' and nxt == '/':
                bc = False
                i += 1
        elif ins:
            if esc:
                esc = False
            elif c == '\\':
                esc = True
            elif c == '"':
                ins = False
        elif inc:
            if esc:
                esc = False
            elif c == '\\':
                esc = True
            elif c == "'":
                inc = False
        else:
            if c == '/' and nxt == '/':
                lc = True
                i += 1
            elif c == '/' and nxt == '*':
                bc = True
                i += 1
            elif c == '"':
                ins = True
            elif c == "'":
                inc = True
            elif c == '{':
                depth += 1
            elif c == '}':
                depth -= 1
                if depth == 0:
                    return start, i + 1
        i += 1
    return None


main = MAIN.read_text(encoding='utf-8')
client = CLIENT.read_text(encoding='utf-8')
build = BUILD.read_text(encoding='utf-8')

if 'V95157_R2544_264_SPARTACUS_PRO_CLEAN_UI' not in main:
    raise RuntimeError(f'{MARKER} requires V95157')
if MARKER in main or MARKER in client:
    raise RuntimeError(f'{MARKER} already applied')
if 'ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY' not in client:
    raise RuntimeError(f'{MARKER} PC-only boundary missing')

# 1) BrainHubClient.java: bump version to 9.5.152, gzip + 8MB cap, compact frames, & dual-source Office chart data
client = replace(
    client,
    '    public static final String LOCAL_APK_VERSION = "9.5.151";',
    '    public static final String LOCAL_APK_VERSION = "9.5.155";'
)

client = replace(
    client,
    '        conn.setRequestProperty("Authorization", "Bearer " + bearer);\n'
    '        conn.setRequestProperty("Accept", "application/json");\n',
    '        conn.setRequestProperty("Authorization", "Bearer " + bearer);\n'
    '        conn.setRequestProperty("Accept", "application/json");\n'
    '        conn.setRequestProperty("Accept-Encoding", "gzip"); // ' + MARKER + '\n'
)

client = replace(
    client,
    '            try (InputStream in = source; ByteArrayOutputStream out = new ByteArrayOutputStream()) {\n'
    '                byte[] buf = new byte[4096]; int n;\n'
    '                while ((n=in.read(buf))!=-1) { out.write(buf,0,n); if (out.size()>1048576) throw new Exception("BrainHub yanıtı çok büyük"); }\n',
    '            InputStream decoded = "gzip".equalsIgnoreCase(conn.getContentEncoding()) ? new java.util.zip.GZIPInputStream(source) : source;\n'
    '            try (InputStream in = decoded; ByteArrayOutputStream out = new ByteArrayOutputStream()) {\n'
    '                byte[] buf = new byte[8192]; int n;\n'
    '                while ((n=in.read(buf))!=-1) { out.write(buf,0,n); if (out.size()>8388608) throw new Exception("BrainHub yanıtı çok büyük"); } // ' + MARKER + '\n'
)

client = replace(
    client,
    '        JSONObject out = post(c, "/live/spartacus", body, true);\n'
    '        if (out != null && out.optBoolean("ok", false)) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_spartacus_full", out.toString())\n'
    '                .putLong("r2544_255_spartacus_full_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return out;\n',
    '        JSONObject out = compactSpartacusPayload(post(c, "/live/spartacus", body, true));\n'
    '        if (out != null && out.optBoolean("ok", false)) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_spartacus_full", out.toString())\n'
    '                .putLong("r2544_255_spartacus_full_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return out;\n'
)

client = replace(
    client,
    '    public static JSONObject spartacusFull(Context c) throws Exception {\n'
    '        check(c);\n'
    '        JSONObject full = get(c, "/live/spartacus");\n'
    '        if (full != null && full.optBoolean("ok", false)) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_spartacus_full", full.toString())\n'
    '                .putLong("r2544_255_spartacus_full_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return full;\n'
    '    }\n',
    '    // ' + MARKER + ': strip bulky multi-TF raw candle frames from persisted spartacus telemetry.\n'
    '    public static JSONObject compactSpartacusPayload(JSONObject raw) {\n'
    '        if (raw == null) return null;\n'
    '        try {\n'
    '            JSONObject lc = raw.optJSONObject("lastChart");\n'
    '            if (lc != null) lc.remove("frames");\n'
    '            JSONObject bySym = raw.optJSONObject("chartsBySym");\n'
    '            if (bySym != null) {\n'
    '                java.util.Iterator<String> it = bySym.keys();\n'
    '                while (it.hasNext()) {\n'
    '                    JSONObject rec = bySym.optJSONObject(it.next());\n'
    '                    if (rec != null) rec.remove("frames");\n'
    '                }\n'
    '            }\n'
    '        } catch (Throwable ignored) {}\n'
    '        return raw;\n'
    '    }\n'
    '    private static final java.util.concurrent.ConcurrentHashMap<String, JSONObject> V95158_CHART_CACHE = new java.util.concurrent.ConcurrentHashMap<>();\n'
    '    public static JSONObject peekCachedOfficeChart(String symbol, String tf) {\n'
    '        if (symbol == null) return null;\n'
    '        String sym = symbol.trim().toUpperCase(java.util.Locale.US);\n'
    '        if (!sym.isEmpty() && !sym.endsWith("USDT")) sym = sym + "USDT";\n'
    '        String stf = tf == null ? "15m" : tf.trim().toLowerCase(java.util.Locale.US);\n'
    '        JSONObject hit = V95158_CHART_CACHE.get(sym + ":" + stf);\n'
    '        if (hit != null && (System.currentTimeMillis() - hit.optLong("_cachedAtMs", 0L) < 120000L)) return hit;\n'
    '        return null;\n'
    '    }\n'
    '    public static JSONObject fetchOfficeChartData(Context c, String symbol, String tf, JSONObject spState) throws Exception {\n'
    '        String sym = symbol == null ? "" : symbol.trim().toUpperCase(java.util.Locale.US);\n'
    '        if (!sym.isEmpty() && !sym.endsWith("USDT")) sym = sym + "USDT";\n'
    '        if (!sym.matches("[A-Z0-9]{2,28}USDT")) throw new Exception("Sembol geçersiz: " + sym);\n'
    '        String stf = tf == null ? "15m" : tf.trim().toLowerCase(java.util.Locale.US);\n'
    '        if (!stf.matches("1m|3m|5m|15m|30m|1h|4h|1d")) stf = "15m";\n'
    '        String cacheKey = sym + ":" + stf;\n'
    '        long nowMs = System.currentTimeMillis();\n'
    '        JSONObject cached = V95158_CHART_CACHE.get(cacheKey);\n'
    '        if (cached != null && nowMs - cached.optLong("_cachedAtMs", 0L) < 4500L) return cached;\n'
    '        if (c != null && configured(c)) {\n'
    '            try {\n'
    '                JSONObject srv = get(c, "/live/spartacus-chart?symbol=" + sym + "&tf=" + stf + "&bars=64");\n'
    '                if (srv != null && srv.optBoolean("ok", false) && srv.optJSONArray("candles") != null && srv.optJSONArray("candles").length() >= 2) {\n'
    '                    srv.put("_cachedAtMs", nowMs);\n'
    '                    srv.put("_source", "PC_SPARTACUS_CHART");\n'
    '                    V95158_CHART_CACHE.put(cacheKey, srv);\n'
    '                    return srv;\n'
    '                }\n'
    '            } catch (Throwable ignored) {}\n'
    '        }\n'
    '        HttpURLConnection kConn = (HttpURLConnection) new URL("https://fapi.binance.com/fapi/v1/klines?symbol=" + sym + "&interval=" + stf + "&limit=64").openConnection();\n'
    '        kConn.setRequestMethod("GET"); kConn.setConnectTimeout(5000); kConn.setReadTimeout(8000);\n'
    '        kConn.setRequestProperty("Accept", "application/json");\n'
    '        JSONArray rawK;\n'
    '        try {\n'
    '            int kCode = kConn.getResponseCode();\n'
    '            if (kCode < 200 || kCode >= 300) throw new Exception("Binance kline HTTP " + kCode);\n'
    '            try (InputStream kin = kConn.getInputStream(); ByteArrayOutputStream kout = new ByteArrayOutputStream()) {\n'
    '                byte[] kbuf = new byte[8192]; int kn;\n'
    '                while ((kn = kin.read(kbuf)) != -1) { kout.write(kbuf, 0, kn); if (kout.size() > 1048576) break; }\n'
    '                rawK = new JSONArray(kout.toString("UTF-8"));\n'
    '            }\n'
    '        } finally { kConn.disconnect(); }\n'
    '        JSONArray candles = new JSONArray();\n'
    '        double minLow = Double.MAX_VALUE, maxHigh = 0.0, lastClose = 0.0;\n'
    '        for (int ki = 0; ki < rawK.length(); ki++) {\n'
    '            JSONArray row = rawK.optJSONArray(ki);\n'
    '            if (row == null || row.length() < 7) continue;\n'
    '            double o = Double.parseDouble(row.optString(1, "0"));\n'
    '            double h = Double.parseDouble(row.optString(2, "0"));\n'
    '            double l = Double.parseDouble(row.optString(3, "0"));\n'
    '            double cl = Double.parseDouble(row.optString(4, "0"));\n'
    '            double v = Double.parseDouble(row.optString(5, "0"));\n'
    '            long ct = row.optLong(6, 0L);\n'
    '            JSONObject co = new JSONObject();\n'
    '            co.put("t", row.optLong(0, 0L)); co.put("o", o); co.put("h", h); co.put("l", l); co.put("c", cl); co.put("v", v);\n'
    '            co.put("f", ct > nowMs);\n'
    '            candles.put(co);\n'
    '            if (l > 0 && l < minLow) minLow = l;\n'
    '            if (h > maxHigh) maxHigh = h;\n'
    '            lastClose = cl;\n'
    '        }\n'
    '        if (candles.length() < 2) throw new Exception("Mum verisi yetersiz");\n'
    '        JSONArray levels = new JSONArray(), zones = new JSONArray();\n'
    '        String posSide = null;\n'
    '        JSONObject spRef = spState;\n'
    '        if (spRef == null && c != null) {\n'
    '            try {\n'
    '                String cachedSp = c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).getString("r2544_255_spartacus_full", "{}");\n'
    '                spRef = new JSONObject(cachedSp);\n'
    '            } catch (Throwable ignored) {}\n'
    '        }\n'
    '        if (spRef != null) {\n'
    '            JSONArray openArr = spRef.optJSONArray("open");\n'
    '            if (openArr != null) {\n'
    '                for (int oi = 0; oi < openArr.length(); oi++) {\n'
    '                    JSONObject lot = openArr.optJSONObject(oi);\n'
    '                    if (lot == null || !sym.equalsIgnoreCase(lot.optString("sym", ""))) continue;\n'
    '                    posSide = lot.optString("side", "");\n'
    '                    double ep = lot.optDouble("entry", 0), spPx = lot.optDouble("stop", 0), tpPx = lot.optDouble("target", 0);\n'
    '                    if (ep > 0) levels.put(new JSONObject().put("price", ep).put("name", "GİRİŞ").put("color", "#edf4ff").put("kind", "primary"));\n'
    '                    if (spPx > 0) levels.put(new JSONObject().put("price", spPx).put("name", "GÜNCEL SL").put("color", "#ff6b79").put("kind", "primary"));\n'
    '                    if (tpPx > 0) levels.put(new JSONObject().put("price", tpPx).put("name", "HEDEF").put("color", "#49ddac").put("kind", "primary"));\n'
    '                    JSONObject liqObj = lot.optJSONObject("liquidation");\n'
    '                    if (liqObj != null && liqObj.optBoolean("available", false) && liqObj.optBoolean("current", false) && "BINANCE_POSITION_RISK_V3".equals(liqObj.optString("source", "")) && liqObj.optDouble("liquidationPrice", 0) > 0) {\n'
    '                        levels.put(new JSONObject().put("price", liqObj.optDouble("liquidationPrice", 0)).put("name", "BORSA LİKİDASYON").put("color", "#ff8af0").put("kind", "primary"));\n'
    '                    }\n'
    '                    break;\n'
    '                }\n'
    '            }\n'
    '            JSONObject bySym = spRef.optJSONObject("chartsBySym");\n'
    '            JSONObject rec = bySym == null ? null : bySym.optJSONObject(sym);\n'
    '            JSONObject hc = rec == null ? null : rec.optJSONObject("humanChart");\n'
    '            if ("15m".equals(stf) && hc != null) {\n'
    '                JSONArray obs = hc.optJSONArray("orderBlocks");\n'
    '                JSONObject bestBull = null, bestBear = null;\n'
    '                double dBull = Double.MAX_VALUE, dBear = Double.MAX_VALUE;\n'
    '                if (obs != null) {\n'
    '                    for (int bi = 0; bi < obs.length(); bi++) {\n'
    '                        JSONObject ob = obs.optJSONObject(bi);\n'
    '                        if (ob == null || ob.optBoolean("broken", false)) continue;\n'
    '                        double lo = ob.optDouble("low", 0), hi = ob.optDouble("high", 0);\n'
    '                        if (!(hi > lo && lo > 0)) continue;\n'
    '                        double mid = (lo + hi) * 0.5;\n'
    '                        double dist = Math.abs(mid - lastClose);\n'
    '                        String dir = ob.optString("side", ob.optString("kind", ob.optString("type", ""))).toUpperCase(java.util.Locale.US);\n'
    '                        if (dir.contains("BULL") || dir.contains("ALIM")) {\n'
    '                            if (dist < dBull) { dBull = dist; bestBull = ob; }\n'
    '                        } else if (dir.contains("BEAR") || dir.contains("SAT")) {\n'
    '                            if (dist < dBear) { dBear = dist; bestBear = ob; }\n'
    '                        }\n'
    '                    }\n'
    '                }\n'
    '                if (bestBull != null) {\n'
    '                    double lo = bestBull.optDouble("low", 0), hi = bestBull.optDouble("high", 0);\n'
    '                    zones.put(new JSONObject().put("low", lo).put("high", hi).put("color", "#56c4ee"));\n'
    '                    levels.put(new JSONObject().put("price", (lo + hi) * 0.5).put("name", "ALIM EMİR BLOĞU").put("color", "#56c4ee").put("kind", "study"));\n'
    '                }\n'
    '                if (bestBear != null) {\n'
    '                    double lo = bestBear.optDouble("low", 0), hi = bestBear.optDouble("high", 0);\n'
    '                    zones.put(new JSONObject().put("low", lo).put("high", hi).put("color", "#bd9aff"));\n'
    '                    levels.put(new JSONObject().put("price", (lo + hi) * 0.5).put("name", "SATIŞ EMİR BLOĞU").put("color", "#bd9aff").put("kind", "study"));\n'
    '                }\n'
    '            }\n'
    '        }\n'
    '        if (lastClose > 0) levels.put(new JSONObject().put("price", lastClose).put("name", "SON MUM FİYATI").put("color", "#ffd66b").put("kind", "primary"));\n'
    '        // Fallback swing liquidity + OB detection directly from candles if not present\n'
    '        int clLen = candles.length() - 1;\n'
    '        if (zones.length() == 0 && clLen >= 8) {\n'
    '            double bestBullLo = 0, bestBullHi = 0, bestBearLo = 0, bestBearHi = 0;\n'
    '            for (int i = clLen - 3; i >= 3; i--) {\n'
    '                JSONObject c0 = candles.optJSONObject(i), c1 = candles.optJSONObject(i + 1), c2 = candles.optJSONObject(i + 2);\n'
    '                if (c0 == null || c1 == null || c2 == null) continue;\n'
    '                double l0 = c0.optDouble("l", 0), h0 = c0.optDouble("h", 0);\n'
    '                if (bestBullHi == 0 && c0.optDouble("c", 0) < c0.optDouble("o", 0) && c1.optDouble("c", 0) > c1.optDouble("o", 0) && c2.optDouble("c", 0) > h0 && lastClose > l0) {\n'
    '                    bestBullLo = l0; bestBullHi = h0;\n'
    '                }\n'
    '                if (bestBearHi == 0 && c0.optDouble("c", 0) > c0.optDouble("o", 0) && c1.optDouble("c", 0) < c1.optDouble("o", 0) && c2.optDouble("c", 0) < l0 && lastClose < h0) {\n'
    '                    bestBearLo = l0; bestBearHi = h0;\n'
    '                }\n'
    '                if (bestBullHi > 0 && bestBearHi > 0) break;\n'
    '            }\n'
    '            if (bestBullHi > bestBullLo) {\n'
    '                zones.put(new JSONObject().put("low", bestBullLo).put("high", bestBullHi).put("color", "#56c4ee"));\n'
    '                levels.put(new JSONObject().put("price", (bestBullLo + bestBullHi) * 0.5).put("name", "ALIM EMİR BLOĞU").put("color", "#56c4ee").put("kind", "study"));\n'
    '            }\n'
    '            if (bestBearHi > bestBearLo) {\n'
    '                zones.put(new JSONObject().put("low", bestBearLo).put("high", bestBearHi).put("color", "#bd9aff"));\n'
    '                levels.put(new JSONObject().put("price", (bestBearLo + bestBearHi) * 0.5).put("name", "SATIŞ EMİR BLOĞU").put("color", "#bd9aff").put("kind", "study"));\n'
    '            }\n'
    '        }\n'
    '        double upLiq = 0.0, dnLiq = 0.0, dUp = Double.MAX_VALUE, dDn = Double.MAX_VALUE;\n'
    '        for (int i = 3; i < clLen - 2; i++) {\n'
    '            double hi = candles.optJSONObject(i).optDouble("h", 0), lo = candles.optJSONObject(i).optDouble("l", 0);\n'
    '            boolean isSwHi = hi >= candles.optJSONObject(i - 1).optDouble("h", 0) && hi >= candles.optJSONObject(i - 2).optDouble("h", 0) && hi >= candles.optJSONObject(i + 1).optDouble("h", 0) && hi >= candles.optJSONObject(i + 2).optDouble("h", 0);\n'
    '            boolean isSwLo = lo <= candles.optJSONObject(i - 1).optDouble("l", 0) && lo <= candles.optJSONObject(i - 2).optDouble("l", 0) && lo <= candles.optJSONObject(i + 1).optDouble("l", 0) && lo <= candles.optJSONObject(i + 2).optDouble("l", 0);\n'
    '            if (isSwHi && hi > lastClose && (hi - lastClose) < dUp) { dUp = hi - lastClose; upLiq = hi; }\n'
    '            if (isSwLo && lo < lastClose && (lastClose - lo) < dDn) { dDn = lastClose - lo; dnLiq = lo; }\n'
    '        }\n'
    '        if (upLiq == 0 && maxHigh > lastClose) upLiq = maxHigh;\n'
    '        if (dnLiq == 0 && minLow < Double.MAX_VALUE && minLow < lastClose) dnLiq = minLow;\n'
    '        if (upLiq > 0) levels.put(new JSONObject().put("price", upLiq).put("name", "ÜST LİKİDİTE").put("color", "#ffa66b").put("kind", "study"));\n'
    '        if (dnLiq > 0) levels.put(new JSONObject().put("price", dnLiq).put("name", "ALT LİKİDİTE").put("color", "#78bfff").put("kind", "study"));\n'
    '        JSONObject resObj = new JSONObject();\n'
    '        resObj.put("ok", true); resObj.put("symbol", sym); resObj.put("tf", stf);\n'
    '        resObj.put("positionSide", posSide == null ? JSONObject.NULL : posSide);\n'
    '        resObj.put("candles", candles); resObj.put("zones", zones); resObj.put("levels", levels);\n'
    '        resObj.put("_cachedAtMs", nowMs); resObj.put("_source", "BINANCE_KLINES_LIVE");\n'
    '        V95158_CHART_CACHE.put(cacheKey, resObj);\n'
    '        return resObj;\n'
    '    }\n'
    '    public static JSONObject spartacusFull(Context c) throws Exception {\n'
    '        check(c);\n'
    '        JSONObject full = compactSpartacusPayload(get(c, "/live/spartacus"));\n'
    '        if (full != null && full.optBoolean("ok", false)) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_spartacus_full", full.toString())\n'
    '                .putLong("r2544_255_spartacus_full_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return full;\n'
    '    }\n'
)

# 2) MainActivity.java: eliminate noisy toast inside v95155ManualRefresh & fix GearCanvas height/visibility
refresh_bounds = method_bounds(main, '    private void v95155ManualRefresh(final android.content.SharedPreferences sp) {')
if not refresh_bounds:
    raise RuntimeError(f'{MARKER} v95155ManualRefresh bounds not found')

new_refresh = r'''    private String v95158LastSyncLabel = "";
    private String v95158SelectedChartSym = "";
    private String v95158SelectedChartTf = "15m";
    private boolean v95158UserPickedChartSym = false;
    private int v95158HoverCandleIdx = -1;
    private String v95158HoverChartKey = "";
    private final android.os.Handler v95158AutoHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private volatile boolean v95158AutoRunning = false;
    private volatile boolean v95158SyncBusy = false;
    private volatile long v95158LastWalletAt = 0L;
    private volatile long v95158TouchCooldownUntil = 0L;
    private final Runnable v95158AutoSyncRunnable = new Runnable() {
        @Override
        public void run() {
            if (!v95158AutoRunning || isFinishing()) return;
            v95158SyncNow(false);
            if (v95158AutoRunning) v95158AutoHandler.postDelayed(this, 3500L);
        }
    };

    private void v95158StartAutoSync() {
        v95158AutoRunning = true;
        v95158AutoHandler.removeCallbacks(v95158AutoSyncRunnable);
        v95158AutoHandler.postDelayed(v95158AutoSyncRunnable, 400L);
    }

    private void v95158StopAutoSync() {
        v95158AutoRunning = false;
        v95158AutoHandler.removeCallbacks(v95158AutoSyncRunnable);
    }

    private void v95158SyncNow(final boolean manual) {
        if (!manual && (v95158SyncBusy || !BrainHubClient.configured(this))) return;
        v95158SyncBusy = true;
        v95132Io.execute(() -> {
            String errTxt = null;
            boolean syncedOk = false;
            try {
                BrainHubClient.spartacusFull(this);
                long nowSync = System.currentTimeMillis();
                if (manual || nowSync - v95158LastWalletAt >= 7500L) {
                    try { BrainHubClient.realWallet(this); v95158LastWalletAt = nowSync; } catch (Throwable ignored) {}
                }
                BrainHubClient.liveStatus(this);
                java.text.SimpleDateFormat fmtSync = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US);
                v95158LastSyncLabel = (manual ? "Yenilendi • " : "Canlı 3sn • ") + fmtSync.format(new java.util.Date());
                syncedOk = true;
            } catch (Throwable errSync) {
                errTxt = "Yenileme hatası: " + V95113PcTruth.err(errSync);
                if (manual || v95158LastSyncLabel.isEmpty()) v95158LastSyncLabel = errTxt;
            } finally {
                v95158SyncBusy = false;
            }
            final String errToShow = manual ? errTxt : null;
            final boolean doRedraw = manual || syncedOk;
            runOnUiThread(() -> {
                if (isFinishing()) return;
                if (errToShow != null) Toast.makeText(this, errToShow, Toast.LENGTH_SHORT).show();
                if (doRedraw && (manual || (v9549CanRebuildUi() && System.currentTimeMillis() >= v95158TouchCooldownUntil))) {
                    try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
                }
            });
        });
    }

    private void v95155ManualRefresh(final android.content.SharedPreferences sp) {
        v95158SyncNow(true);
    }'''
main = main[:refresh_bounds[0]] + new_refresh + main[refresh_bounds[1]:]

# Replace v95155OpenChartDialog with native Office vector callout chart viewer + fullscreen pinch/drag support
dialog_bounds = method_bounds(main, '    private void v95155OpenChartDialog(final String rawSym, final String initTf) {')
if not dialog_bounds:
    raise RuntimeError(f'{MARKER} v95155OpenChartDialog bounds not found')

new_open_dialog = r'''    private static int v95158ParseHexColor(String hexStr, int fallbackCol) {
        if (hexStr == null || hexStr.isEmpty()) return fallbackCol;
        try { return android.graphics.Color.parseColor(hexStr.trim()); }
        catch (Throwable ignored) { return fallbackCol; }
    }

    private static String v95158FmtChartPx(double v) {
        if (Double.isNaN(v) || v == 0) return "0";
        double abs = Math.abs(v);
        if (abs >= 1000) return String.format(java.util.Locale.US, "%.2f", v);
        if (abs >= 10) return String.format(java.util.Locale.US, "%.3f", v);
        if (abs >= 1) return String.format(java.util.Locale.US, "%.4f", v);
        if (abs >= 0.01) return String.format(java.util.Locale.US, "%.5f", v);
        if (abs >= 0.0001) return String.format(java.util.Locale.US, "%.6f", v);
        return String.format(java.util.Locale.US, "%.7f", v);
    }

    private static String v95158TfTurkish(String tfStr) {
        if ("1m".equals(tfStr)) return "1 dakika";
        if ("5m".equals(tfStr)) return "5 dakika";
        if ("15m".equals(tfStr)) return "15 dakika";
        if ("1h".equals(tfStr)) return "1 saat";
        if ("4h".equals(tfStr)) return "4 saat";
        return tfStr == null ? "15 dakika" : tfStr;
    }

    private android.widget.LinearLayout.LayoutParams v95158Lp(int widthPx, int heightPx, float weightVal, int topDp, int rightDp) {
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(widthPx, heightPx, weightVal);
        lp.setMargins(0, topDp > 0 ? dp(topDp) : 0, rightDp > 0 ? dp(rightDp) : 0, 0);
        return lp;
    }

    private android.view.View v95158CreateOfficeChartCanvas(final String sym, final String initTf, final org.json.JSONObject spState, final int heightDp, final android.widget.TextView crosshairInfoTv) {
        final org.json.JSONObject[] chartHolder = new org.json.JSONObject[] { BrainHubClient.peekCachedOfficeChart(sym, initTf) };
        final String[] tfHolder = new String[] { initTf == null ? "15m" : initTf };
        final String chartKey = sym + ":" + tfHolder[0];
        final int[] hoverIdx = new int[] { chartKey.equals(v95158HoverChartKey) ? v95158HoverCandleIdx : -1 };

        final android.view.View canvasView = new android.view.View(this) {
            final android.graphics.Paint pPaint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            final android.graphics.RectF pRect = new android.graphics.RectF();
            @Override
            protected void onDraw(android.graphics.Canvas cvs) {
                super.onDraw(cvs);
                int w = getWidth(), h = getHeight();
                if (w <= dp(40) || h <= dp(40)) return;

                // Dark obsidian-navy backdrop matching Office renderPositionChartSvg (#0d1420)
                pPaint.setStyle(android.graphics.Paint.Style.FILL);
                pPaint.setShader(null);
                pPaint.setPathEffect(null);
                pPaint.setColor(android.graphics.Color.rgb(13, 20, 32));
                cvs.drawRect(0, 0, w, h, pPaint);

                org.json.JSONObject data = chartHolder[0];
                if (data == null || data.optJSONArray("candles") == null || data.optJSONArray("candles").length() < 2) {
                    pPaint.setColor(android.graphics.Color.rgb(150, 169, 191));
                    pPaint.setTextAlign(android.graphics.Paint.Align.CENTER);
                    pPaint.setTextSize(dp(11));
                    pPaint.setTypeface(Typeface.DEFAULT);
                    cvs.drawText(sym + " • " + v95158TfTurkish(tfHolder[0]) + " yükleniyor…", w * 0.5f, h * 0.5f, pPaint);
                    return;
                }

                org.json.JSONArray cArr = data.optJSONArray("candles");
                org.json.JSONArray zArr = data.optJSONArray("zones");
                org.json.JSONArray lArr = data.optJSONArray("levels");
                int cnt = cArr.length();
                String posSide = data.optString("positionSide", "");
                if ("null".equals(posSide)) posSide = "";

                float plotL = Math.max(dp(44), w * 0.148f);
                float plotR = w * 0.620f;
                float plotT = dp(24);
                float plotB = h * 0.77f;
                float volT = h * 0.81f;
                float volB = h * 0.94f;
                float cardX = plotR + dp(10);
                float cardW = w - cardX - dp(4);

                // Header: SYM · TF · SIDE
                pPaint.setTextAlign(android.graphics.Paint.Align.LEFT);
                pPaint.setColor(android.graphics.Color.rgb(230, 238, 251));
                pPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
                pPaint.setTextSize(dp(11));
                String headTitle = sym + " · " + v95158TfTurkish(tfHolder[0]) + (posSide.isEmpty() ? "" : " · " + posSide);
                cvs.drawText(headTitle, plotL, dp(16), pPaint);

                // Price range includes candles AND all levels + 9% padding
                double minP = Double.MAX_VALUE, maxP = 0.0, maxVol = 1.0, lastClose = 0.0;
                for (int ci = 0; ci < cnt; ci++) {
                    org.json.JSONObject cd = cArr.optJSONObject(ci);
                    if (cd == null) continue;
                    double lo = cd.optDouble("l", 0), hi = cd.optDouble("h", 0), vol = cd.optDouble("v", 0);
                    if (lo > 0 && lo < minP) minP = lo;
                    if (hi > maxP) maxP = hi;
                    if (vol > maxVol) maxVol = vol;
                    lastClose = cd.optDouble("c", lastClose);
                }
                java.util.List<double[]> lvlNum = new java.util.ArrayList<>();
                java.util.List<String> lvlName = new java.util.ArrayList<>();
                java.util.List<Integer> lvlCol = new java.util.ArrayList<>();
                if (lArr != null) {
                    for (int li = 0; li < lArr.length(); li++) {
                        org.json.JSONObject lv = lArr.optJSONObject(li);
                        if (lv == null) continue;
                        double pr = lv.optDouble("price", 0);
                        if (!(pr > 0)) continue;
                        if (pr < minP) minP = pr;
                        if (pr > maxP) maxP = pr;
                        int col = v95158ParseHexColor(lv.optString("color", "#edf4ff"), android.graphics.Color.rgb(237, 244, 255));
                        boolean isPrimary = !"study".equals(lv.optString("kind", "primary"));
                        lvlNum.add(new double[] { pr, 0.0, isPrimary ? 1.0 : 0.0 });
                        lvlName.add(lv.optString("name", ""));
                        lvlCol.add(col);
                    }
                }
                double padP = Math.max(maxP - minP, Math.abs(lastClose) * 0.001) * 0.09;
                double minRange = minP - padP;
                double maxRange = maxP + padP;
                if (!(maxRange > minRange)) { maxRange = lastClose * 1.02; minRange = lastClose * 0.98; }

                // 6 horizontal gridlines (#263344) + left Y-axis prices (#96a9bf)
                pPaint.setTypeface(Typeface.MONOSPACE);
                pPaint.setTextSize(dp(8));
                for (int gi = 0; gi <= 5; gi++) {
                    float gy = plotT + (plotB - plotT) * gi / 5f;
                    pPaint.setStyle(android.graphics.Paint.Style.STROKE);
                    pPaint.setStrokeWidth(1f);
                    pPaint.setColor(android.graphics.Color.rgb(38, 51, 68));
                    cvs.drawLine(plotL, gy, plotR, gy, pPaint);
                    pPaint.setStyle(android.graphics.Paint.Style.FILL);
                    pPaint.setTextAlign(android.graphics.Paint.Align.RIGHT);
                    pPaint.setColor(android.graphics.Color.rgb(150, 169, 191));
                    double gp = maxRange - (maxRange - minRange) * gi / 5.0;
                    cvs.drawText(v95158FmtChartPx(gp), plotL - dp(3), gy + dp(3), pPaint);
                }

                // Order block translucent zones
                if (zArr != null) {
                    pPaint.setStyle(android.graphics.Paint.Style.FILL);
                    for (int zi = 0; zi < zArr.length(); zi++) {
                        org.json.JSONObject zn = zArr.optJSONObject(zi);
                        if (zn == null) continue;
                        double zlo = zn.optDouble("low", 0), zhi = zn.optDouble("high", 0);
                        if (!(zhi > zlo)) continue;
                        float zyTop = plotT + (float) ((maxRange - zhi) / (maxRange - minRange)) * (plotB - plotT);
                        float zyBot = plotT + (float) ((maxRange - zlo) / (maxRange - minRange)) * (plotB - plotT);
                        zyTop = Math.max(plotT, zyTop);
                        zyBot = Math.min(plotB, zyBot);
                        if (zyBot <= zyTop) continue;
                        int zc = v95158ParseHexColor(zn.optString("color", "#56c4ee"), android.graphics.Color.rgb(86, 196, 238));
                        pPaint.setColor(android.graphics.Color.argb(26, android.graphics.Color.red(zc), android.graphics.Color.green(zc), android.graphics.Color.blue(zc)));
                        cvs.drawRect(plotL, zyTop, plotR, zyBot, pPaint);
                    }
                }

                // Candles + volume bars
                float stepW = (plotR - plotL) / (float) cnt;
                float bodyW = Math.max(2f, stepW * 0.64f);
                for (int ci = 0; ci < cnt; ci++) {
                    org.json.JSONObject cd = cArr.optJSONObject(ci);
                    if (cd == null) continue;
                    double op = cd.optDouble("o", 0), hi = cd.optDouble("h", 0), lo = cd.optDouble("l", 0), cl = cd.optDouble("c", 0), vol = cd.optDouble("v", 0);
                    boolean up = cl >= op;
                    int cCol = up ? android.graphics.Color.rgb(54, 212, 154) : android.graphics.Color.rgb(255, 107, 121);
                    float cx = plotL + (ci + 0.5f) * stepW;
                    float yHi = plotT + (float) ((maxRange - hi) / (maxRange - minRange)) * (plotB - plotT);
                    float yLo = plotT + (float) ((maxRange - lo) / (maxRange - minRange)) * (plotB - plotT);
                    float yOp = plotT + (float) ((maxRange - op) / (maxRange - minRange)) * (plotB - plotT);
                    float yCl = plotT + (float) ((maxRange - cl) / (maxRange - minRange)) * (plotB - plotT);

                    pPaint.setStyle(android.graphics.Paint.Style.STROKE);
                    pPaint.setStrokeWidth(Math.max(1f, dp(1)));
                    pPaint.setColor(cCol);
                    cvs.drawLine(cx, yHi, cx, yLo, pPaint);

                    pPaint.setStyle(android.graphics.Paint.Style.FILL);
                    float bTop = Math.min(yOp, yCl);
                    float bBot = Math.max(yOp, yCl);
                    if (bBot - bTop < 2f) bBot = bTop + 2f;
                    cvs.drawRect(cx - bodyW * 0.5f, bTop, cx + bodyW * 0.5f, bBot, pPaint);

                    float vh = (float) (vol / maxVol) * (volB - volT);
                    pPaint.setColor(android.graphics.Color.argb(115, android.graphics.Color.red(cCol), android.graphics.Color.green(cCol), android.graphics.Color.blue(cCol)));
                    cvs.drawRect(cx - bodyW * 0.5f, volB - vh, cx + bodyW * 0.5f, volB, pPaint);
                }

                // Volume label
                pPaint.setStyle(android.graphics.Paint.Style.FILL);
                pPaint.setTextAlign(android.graphics.Paint.Align.LEFT);
                pPaint.setColor(android.graphics.Color.rgb(150, 169, 191));
                pPaint.setTypeface(Typeface.DEFAULT);
                pPaint.setTextSize(dp(8));
                cvs.drawText("HACİM", plotL, volT - dp(2), pPaint);

                // Interactive crosshair if touched
                if (hoverIdx[0] >= 0 && hoverIdx[0] < cnt) {
                    float hx = plotL + (hoverIdx[0] + 0.5f) * stepW;
                    pPaint.setStyle(android.graphics.Paint.Style.STROKE);
                    pPaint.setStrokeWidth(1.5f);
                    pPaint.setColor(android.graphics.Color.argb(180, 148, 163, 184));
                    pPaint.setPathEffect(new android.graphics.DashPathEffect(new float[] { dp(4), dp(3) }, 0));
                    cvs.drawLine(hx, plotT, hx, volB, pPaint);
                    pPaint.setPathEffect(null);
                }

                // 2-pass non-overlapping right callout box layout (exact port of market.js:1849-1853)
                Integer[] order = new Integer[lvlNum.size()];
                for (int oi = 0; oi < order.length; oi++) order[oi] = oi;
                java.util.Arrays.sort(order, (idxA, idxB) -> Double.compare(lvlNum.get(idxB)[0], lvlNum.get(idxA)[0]));

                float boxH = Math.min(dp(26), Math.max(dp(19), (volB - plotT - dp(8)) / Math.max(1, order.length) - dp(2)));
                float boxStep = boxH + getResources().getDisplayMetrics().density * 2.2f;
                float nextY = plotT;
                for (int oi = 0; oi < order.length; oi++) {
                    int idx = order[oi];
                    float yPx = plotT + (float) ((maxRange - lvlNum.get(idx)[0]) / (maxRange - minRange)) * (plotB - plotT);
                    float ly = Math.max(yPx - boxH * 0.42f, nextY);
                    lvlNum.get(idx)[1] = ly;
                    nextY = ly + boxStep;
                }
                for (int oi = order.length - 1; oi >= 0; oi--) {
                    int idx = order[oi];
                    double curLy = lvlNum.get(idx)[1];
                    double maxAllowed = (oi == order.length - 1) ? (volB - boxH) : (lvlNum.get(order[oi + 1])[1] - boxStep);
                    lvlNum.get(idx)[1] = Math.min(curLy, maxAllowed);
                }

                float lblSp = Math.max(6.5f, boxH / getResources().getDisplayMetrics().density * 0.30f);
                float pxSp = Math.max(8.0f, boxH / getResources().getDisplayMetrics().density * 0.40f);
                for (int oi = 0; oi < order.length; oi++) {
                    int idx = order[oi];
                    double priceVal = lvlNum.get(idx)[0];
                    float ly = (float) lvlNum.get(idx)[1];
                    boolean isPrimary = lvlNum.get(idx)[2] > 0.5;
                    int lCol = lvlCol.get(idx);
                    String lTxt = lvlName.get(idx);
                    float yy = plotT + (float) ((maxRange - priceVal) / (maxRange - minRange)) * (plotB - plotT);

                    // Dashed horizontal level line + angled leader connector
                    pPaint.setStyle(android.graphics.Paint.Style.STROKE);
                    pPaint.setStrokeWidth(isPrimary ? 1.8f : 1.2f);
                    pPaint.setColor(android.graphics.Color.argb(175, android.graphics.Color.red(lCol), android.graphics.Color.green(lCol), android.graphics.Color.blue(lCol)));
                    pPaint.setPathEffect(isPrimary ? new android.graphics.DashPathEffect(new float[] { dp(5), dp(3) }, 0) : new android.graphics.DashPathEffect(new float[] { dp(2), dp(5) }, 0));
                    cvs.drawLine(plotL, yy, plotR, yy, pPaint);
                    pPaint.setPathEffect(null);
                    cvs.drawLine(plotR, yy, cardX, ly + boxH * 0.5f, pPaint);

                    // Callout pill (#172334) with 3dp colored left accent bar
                    pPaint.setStyle(android.graphics.Paint.Style.FILL);
                    pPaint.setColor(android.graphics.Color.rgb(23, 35, 52));
                    pRect.set(cardX, ly, cardX + cardW, ly + boxH);
                    cvs.drawRoundRect(pRect, dp(4), dp(4), pPaint);

                    pPaint.setColor(lCol);
                    cvs.drawRect(cardX, ly, cardX + dp(3), ly + boxH, pPaint);

                    pPaint.setTextAlign(android.graphics.Paint.Align.LEFT);
                    pPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
                    pPaint.setTextSize(dp((int) Math.round(lblSp)));
                    if (pPaint.measureText(lTxt) > cardW - dp(8)) {
                        while (lTxt.length() > 4 && pPaint.measureText(lTxt + "…") > cardW - dp(8)) lTxt = lTxt.substring(0, lTxt.length() - 1);
                        lTxt = lTxt + "…";
                    }
                    cvs.drawText(lTxt, cardX + dp(6), ly + boxH * 0.43f, pPaint);

                    pPaint.setColor(android.graphics.Color.rgb(243, 247, 255));
                    pPaint.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
                    pPaint.setTextSize(dp((int) Math.round(pxSp)));
                    cvs.drawText(v95158FmtChartPx(priceVal), cardX + dp(6), ly + boxH * 0.88f, pPaint);
                }
            }
        };

        canvasView.setLayoutParams(new android.widget.LinearLayout.LayoutParams(-1, dp(heightDp)));
        canvasView.setOnTouchListener((vTouch, evTouch) -> {
            org.json.JSONObject data = chartHolder[0];
            org.json.JSONArray cArr = data == null ? null : data.optJSONArray("candles");
            if (cArr == null || cArr.length() < 2) return false;
            int act = evTouch.getAction();
            if (act == android.view.MotionEvent.ACTION_DOWN || act == android.view.MotionEvent.ACTION_MOVE) {
                float w = vTouch.getWidth();
                float plotL = Math.max(dp(44), w * 0.148f);
                float plotR = w * 0.620f;
                float tx = evTouch.getX();
                if (tx >= plotL && tx <= plotR) {
                    v95158TouchCooldownUntil = System.currentTimeMillis() + 2500L;
                    int idx = Math.max(0, Math.min(cArr.length() - 1, (int) (((tx - plotL) / (plotR - plotL)) * cArr.length())));
                    hoverIdx[0] = idx;
                    v95158HoverChartKey = chartKey;
                    v95158HoverCandleIdx = idx;
                    org.json.JSONObject cd = cArr.optJSONObject(idx);
                    if (cd != null && crosshairInfoTv != null) {
                        java.text.SimpleDateFormat df = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault());
                        String tsStr = cd.optLong("t", 0L) > 0 ? df.format(new java.util.Date(cd.optLong("t", 0L))) : "";
                        crosshairInfoTv.setText(String.format(java.util.Locale.US, "%s • A:%s Y:%s D:%s K:%s",
                            tsStr, v95158FmtChartPx(cd.optDouble("o", 0)), v95158FmtChartPx(cd.optDouble("h", 0)),
                            v95158FmtChartPx(cd.optDouble("l", 0)), v95158FmtChartPx(cd.optDouble("c", 0))));
                    }
                    vTouch.invalidate();
                    return true;
                }
            } else if (act == android.view.MotionEvent.ACTION_UP || act == android.view.MotionEvent.ACTION_CANCEL) {
                hoverIdx[0] = -1;
                v95158HoverCandleIdx = -1;
                vTouch.invalidate();
            }
            return false;
        });

        canvasView.setTag(new Object[] { chartHolder, tfHolder });
        v95132Io.execute(() -> {
            try {
                org.json.JSONObject freshChart = BrainHubClient.fetchOfficeChartData(this, sym, tfHolder[0], spState);
                runOnUiThread(() -> {
                    chartHolder[0] = freshChart;
                    canvasView.invalidate();
                    if (crosshairInfoTv != null && hoverIdx[0] < 0) {
                        String srcTag = "PC_SPARTACUS_CHART".equals(freshChart.optString("_source", "")) ? "PC Canlı" : "Binance Canlı";
                        crosshairInfoTv.setText("● " + sym + " (" + tfHolder[0] + ") • " + srcTag + " • Dokun: mum detayı");
                    }
                });
            } catch (Throwable errChart) {
                runOnUiThread(() -> {
                    if (crosshairInfoTv != null) crosshairInfoTv.setText("⚠ Grafik alınamadı: " + V95113PcTruth.err(errChart));
                });
            }
        });
        return canvasView;
    }

    private void v95155OpenChartDialog(final String rawSym, final String initTf) {
        final String sym = rawSym.toUpperCase(java.util.Locale.US).endsWith("USDT") ? rawSym.toUpperCase(java.util.Locale.US) : (rawSym.toUpperCase(java.util.Locale.US) + "USDT");
        final String[] curTf = { initTf == null ? "15m" : initTf };
        final org.json.JSONObject spNow = v95155ReadSpartacusState(getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE));

        android.widget.LinearLayout wrap = new android.widget.LinearLayout(this);
        wrap.setOrientation(android.widget.LinearLayout.VERTICAL);
        wrap.setPadding(dp(10), dp(10), dp(10), dp(10));
        wrap.setBackgroundColor(android.graphics.Color.rgb(8, 12, 20));

        final android.widget.TextView info = text("⏳ " + sym + " (" + curTf[0] + ") canlı ofis grafiği hazırlanıyor…", 11f, android.graphics.Color.rgb(159, 227, 255), true);
        wrap.addView(info);

        android.widget.LinearLayout tfRow = new android.widget.LinearLayout(this);
        tfRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        final android.widget.FrameLayout chartHost = new android.widget.FrameLayout(this);
        final android.widget.Button[] tfBtns = new android.widget.Button[5];
        final String[] tfOpts = new String[]{"1m", "5m", "15m", "1h", "4h"};

        final Runnable mountModalChart = () -> {
            for (int ti = 0; ti < tfOpts.length; ti++) {
                boolean activeTf = tfOpts[ti].equals(curTf[0]);
                android.graphics.drawable.GradientDrawable gd = new android.graphics.drawable.GradientDrawable();
                gd.setCornerRadius(dp(6));
                gd.setColor(activeTf ? android.graphics.Color.rgb(29, 53, 87) : android.graphics.Color.rgb(19, 28, 43));
                gd.setStroke(dp(1), activeTf ? android.graphics.Color.rgb(245, 185, 66) : android.graphics.Color.rgb(36, 50, 70));
                tfBtns[ti].setBackground(gd);
                tfBtns[ti].setTextColor(activeTf ? android.graphics.Color.rgb(245, 185, 66) : android.graphics.Color.rgb(203, 213, 225));
            }
            chartHost.removeAllViews();
            chartHost.addView(v95158CreateOfficeChartCanvas(sym, curTf[0], spNow, 375, info));
        };

        for (int ti = 0; ti < tfOpts.length; ti++) {
            final String tfChoice = tfOpts[ti];
            Button tb = v95157Btn(tfChoice, android.graphics.Color.rgb(19, 28, 43), android.graphics.Color.rgb(36, 50, 70), android.graphics.Color.WHITE, 11f);
            tb.setPadding(dp(4), dp(6), dp(4), dp(6));
            tb.setOnClickListener(tapTfModal -> { curTf[0] = tfChoice; mountModalChart.run(); });
            tfBtns[ti] = tb;
            tfRow.addView(tb, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, ti == tfOpts.length - 1 ? 0 : 4));
        }
        wrap.addView(tfRow, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));
        wrap.addView(chartHost, v95158Lp(-1, dp(375), 0f, 8, 0));
        mountModalChart.run();

        new AlertDialog.Builder(this).setTitle("📈 " + sym + " · Ofis Canlı Grafik").setView(wrap)
            .setNegativeButton("Kapat", null).show();
    }'''
main = main[:dialog_bounds[0]] + new_open_dialog + main[dialog_bounds[1]:]

# 3) Replace v95157Btn + v95153InstallSpartacusCard with Bespoke SPARTACUS Crest UI & Inline Office Chart
card_bounds = method_bounds(main, '    private void v95153InstallSpartacusCard() {')
if not card_bounds:
    raise RuntimeError(f'{MARKER} v95153InstallSpartacusCard bounds not found')

new_bespoke_card = r'''    // ============================================================
    // V95158_R2544_265_SPARTACUS_BESPOKE_CHART_UI:
    // Özgün SPARTACUS Gladyatör Komuta Merkezi + Birebir Ofis Çağrı-Çizgili Grafik.
    // ============================================================
    private android.view.View v95158BuildCrestView() {
        android.view.View crest = new android.view.View(this) {
            final android.graphics.Paint cp = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            final android.graphics.Path path = new android.graphics.Path();
            @Override
            protected void onDraw(android.graphics.Canvas cvs) {
                super.onDraw(cvs);
                float w = getWidth(), h = getHeight();
                if (w <= 0 || h <= 0) return;
                float s = Math.min(w, h) / 100f;
                // Crimson aura
                cp.setStyle(android.graphics.Paint.Style.FILL);
                cp.setColor(android.graphics.Color.argb(46, 220, 38, 38));
                cvs.drawCircle(50f * s, 52f * s, 44f * s, cp);
                // Helmet crest plume (#b91c1c + gold rim #f5b942)
                path.reset();
                path.moveTo(50f * s, 8f * s);
                path.cubicTo(36f * s, 10f * s, 26f * s, 19f * s, 23f * s, 30f * s);
                path.lineTo(32f * s, 29f * s);
                path.cubicTo(36f * s, 22f * s, 43f * s, 18f * s, 50f * s, 17f * s);
                path.cubicTo(57f * s, 18f * s, 64f * s, 22f * s, 68f * s, 29f * s);
                path.lineTo(77f * s, 30f * s);
                path.cubicTo(74f * s, 19f * s, 64f * s, 10f * s, 50f * s, 8f * s);
                path.close();
                cp.setColor(android.graphics.Color.rgb(185, 28, 28));
                cvs.drawPath(path, cp);
                cp.setStyle(android.graphics.Paint.Style.STROKE);
                cp.setStrokeWidth(1.8f * s);
                cp.setColor(android.graphics.Color.rgb(245, 185, 66));
                cvs.drawPath(path, cp);
                // Bronze-steel helmet body
                path.reset();
                path.moveTo(24f * s, 42f * s);
                path.cubicTo(24f * s, 25f * s, 37f * s, 21f * s, 50f * s, 21f * s);
                path.cubicTo(63f * s, 21f * s, 76f * s, 25f * s, 76f * s, 42f * s);
                path.lineTo(78f * s, 66f * s);
                path.lineTo(65f * s, 89f * s);
                path.lineTo(55f * s, 94f * s);
                path.lineTo(53f * s, 70f * s);
                path.lineTo(50f * s, 73f * s);
                path.lineTo(47f * s, 70f * s);
                path.lineTo(45f * s, 94f * s);
                path.lineTo(35f * s, 89f * s);
                path.lineTo(22f * s, 66f * s);
                path.close();
                cp.setStyle(android.graphics.Paint.Style.FILL);
                cp.setColor(android.graphics.Color.rgb(22, 29, 44));
                cvs.drawPath(path, cp);
                cp.setStyle(android.graphics.Paint.Style.STROKE);
                cp.setStrokeWidth(2.4f * s);
                cp.setColor(android.graphics.Color.rgb(245, 185, 66));
                cvs.drawPath(path, cp);
                // Center nose ridge
                cvs.drawLine(50f * s, 22f * s, 50f * s, 54f * s, cp);
                // Glowing amber-crimson eyes
                cp.setStyle(android.graphics.Paint.Style.FILL);
                cp.setColor(android.graphics.Color.rgb(255, 152, 0));
                path.reset();
                path.moveTo(31f * s, 46f * s); path.lineTo(45f * s, 50f * s); path.lineTo(44f * s, 54f * s); path.lineTo(33f * s, 52f * s); path.close();
                cvs.drawPath(path, cp);
                path.reset();
                path.moveTo(69f * s, 46f * s); path.lineTo(55f * s, 50f * s); path.lineTo(56f * s, 54f * s); path.lineTo(67f * s, 52f * s); path.close();
                cvs.drawPath(path, cp);
            }
        };
        android.widget.LinearLayout.LayoutParams crLp = new android.widget.LinearLayout.LayoutParams(dp(42), dp(42));
        crLp.setMargins(0, 0, dp(10), 0);
        crest.setLayoutParams(crLp);
        return crest;
    }

    private android.view.View v95158BuildRailCanvas(final int curStage, final double mfeR, final double pnlR, final int pCol) {
        android.view.View railView = new android.view.View(this) {
            final android.graphics.Paint rp = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            final android.graphics.RectF rr = new android.graphics.RectF();
            @Override
            protected void onDraw(android.graphics.Canvas cvs) {
                super.onDraw(cvs);
                float w = getWidth(), h = getHeight();
                if (w <= 0 || h <= 0) return;
                float padX = dp(10);
                float barY = dp(11);
                float barH = dp(6);
                rp.setStyle(android.graphics.Paint.Style.FILL);
                rp.setShader(new android.graphics.LinearGradient(padX, 0, w - padX, 0,
                    new int[] { android.graphics.Color.rgb(255, 107, 121), android.graphics.Color.rgb(245, 185, 66), android.graphics.Color.rgb(54, 212, 154) },
                    new float[] { 0f, 0.45f, 1f }, android.graphics.Shader.TileMode.CLAMP));
                rr.set(padX, barY, w - padX, barY + barH);
                cvs.drawRoundRect(rr, dp(3), dp(3), rp);
                rp.setShader(null);

                String[] labels = { "KORUMA", "YARI", "BAŞABAŞ", "+%32 KİLİT", "İZ SÜREN" };
                rp.setTextAlign(android.graphics.Paint.Align.CENTER);
                rp.setTextSize(dp(8));
                for (int si = 0; si < 5; si++) {
                    float sx = padX + (w - padX * 2f) * (si / 4f);
                    boolean hit = si <= curStage;
                    rp.setColor(hit ? android.graphics.Color.rgb(245, 185, 66) : android.graphics.Color.rgb(71, 85, 105));
                    cvs.drawCircle(sx, barY + barH * 0.5f, hit ? dp(4) : dp(3), rp);
                    rp.setTypeface(hit ? Typeface.create(Typeface.DEFAULT, Typeface.BOLD) : Typeface.DEFAULT);
                    rp.setColor(hit ? android.graphics.Color.rgb(248, 250, 252) : android.graphics.Color.rgb(100, 116, 139));
                    cvs.drawText(labels[si], sx, barY + barH + dp(13), rp);
                }
                double clampedR = Math.max(-1.0, Math.min(2.2, Double.isNaN(pnlR) ? 0.0 : pnlR));
                float dotX = padX + (float) ((clampedR + 1.0) / 3.2) * (w - padX * 2f);
                rp.setColor(pCol);
                cvs.drawCircle(dotX, barY + barH * 0.5f, dp(6), rp);
                rp.setStyle(android.graphics.Paint.Style.STROKE);
                rp.setStrokeWidth(dp(2));
                rp.setColor(android.graphics.Color.WHITE);
                cvs.drawCircle(dotX, barY + barH * 0.5f, dp(6), rp);
            }
        };
        railView.setLayoutParams(new android.widget.LinearLayout.LayoutParams(-1, dp(34)));
        return railView;
    }

    private android.widget.LinearLayout v95158BuildInlineChartBox(final org.json.JSONObject st, final android.content.SharedPreferences sp) {
        final java.util.LinkedHashSet<String> symSet = new java.util.LinkedHashSet<>();
        org.json.JSONArray openArr = st.optJSONArray("open");
        if (openArr != null) {
            for (int oi = 0; oi < openArr.length(); oi++) {
                String osym = openArr.optJSONObject(oi) == null ? "" : openArr.optJSONObject(oi).optString("sym", "").trim().toUpperCase(java.util.Locale.US);
                if (!osym.isEmpty()) symSet.add(osym.endsWith("USDT") ? osym : (osym + "USDT"));
            }
        }
        org.json.JSONArray top3Arr = st.optJSONObject("top3Arena") == null ? null : st.optJSONObject("top3Arena").optJSONArray("activeTop3");
        if (top3Arr != null) {
            for (int ti = 0; ti < top3Arr.length(); ti++) {
                String tsym = top3Arr.optJSONObject(ti) == null ? "" : top3Arr.optJSONObject(ti).optString("sym", "").trim().toUpperCase(java.util.Locale.US);
                if (!tsym.isEmpty()) symSet.add(tsym.endsWith("USDT") ? tsym : (tsym + "USDT"));
            }
        }
        org.json.JSONArray uniArr = st.optJSONArray("universe");
        if (uniArr != null) {
            for (int ui = 0; ui < Math.min(12, uniArr.length()); ui++) {
                String usym = uniArr.optJSONObject(ui) == null ? "" : uniArr.optJSONObject(ui).optString("sym", "").trim().toUpperCase(java.util.Locale.US);
                if (!usym.isEmpty()) symSet.add(usym.endsWith("USDT") ? usym : (usym + "USDT"));
            }
        }
        if (symSet.isEmpty()) { symSet.add("BTCUSDT"); symSet.add("ETHUSDT"); symSet.add("SOLUSDT"); }
        final String[] allSyms = symSet.toArray(new String[0]);

        String firstOpen = (openArr != null && openArr.length() > 0 && openArr.optJSONObject(0) != null)
            ? openArr.optJSONObject(0).optString("sym", "").toUpperCase(java.util.Locale.US) : "";
        if (!firstOpen.isEmpty() && (!v95158UserPickedChartSym || v95158SelectedChartSym.isEmpty())) {
            v95158SelectedChartSym = firstOpen.endsWith("USDT") ? firstOpen : (firstOpen + "USDT");
        } else if (v95158SelectedChartSym.isEmpty() || !symSet.contains(v95158SelectedChartSym)) {
            v95158SelectedChartSym = allSyms[0];
            v95158UserPickedChartSym = false;
        }
        final String activeSym = v95158SelectedChartSym;
        final String activeTf = v95158SelectedChartTf;

        android.widget.LinearLayout chartBox = v95157PanelBox(android.graphics.Color.rgb(13, 20, 32), android.graphics.Color.rgb(36, 50, 70), 12);
        chartBox.setPadding(dp(8), dp(8), dp(8), dp(8));

        // Toolbar: Sym selector | 1m 5m 15m 1h 4h | Expand
        android.widget.LinearLayout bar = new android.widget.LinearLayout(this);
        bar.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);

        Button btnSym = v95157Btn(activeSym.replace("USDT", "") + " ▾", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(245, 185, 66), android.graphics.Color.rgb(245, 185, 66), 10.5f);
        btnSym.setPadding(dp(8), dp(5), dp(8), dp(5));
        btnSym.setOnClickListener(tapSymPick -> {
            new AlertDialog.Builder(this).setTitle("📈 Grafik Coin Seç")
                .setItems(allSyms, (dlgSymPick, idxSymPick) -> {
                    v95158SelectedChartSym = allSyms[idxSymPick];
                    v95158UserPickedChartSym = true;
                    try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
                }).setNegativeButton("Kapat", null).show();
        });
        bar.addView(btnSym, v95158Lp(-2, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 0, 5));

        for (final String tfOpt : new String[] { "1m", "5m", "15m", "1h", "4h" }) {
            boolean isTf = tfOpt.equals(activeTf);
            Button btnTf = v95157Btn(
                tfOpt,
                isTf ? android.graphics.Color.rgb(29, 53, 87) : android.graphics.Color.rgb(17, 25, 39),
                isTf ? android.graphics.Color.rgb(56, 189, 248) : android.graphics.Color.rgb(36, 50, 70),
                isTf ? android.graphics.Color.rgb(224, 242, 254) : android.graphics.Color.rgb(148, 163, 184),
                10f
            );
            btnTf.setPadding(dp(3), dp(5), dp(3), dp(5));
            btnTf.setOnClickListener(tapTfInline -> {
                v95158SelectedChartTf = tfOpt;
                try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
            });
            bar.addView(btnTf, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 3));
        }

        Button btnFull = v95157Btn("⛶", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(56, 189, 248), android.graphics.Color.rgb(186, 230, 253), 11f);
        btnFull.setPadding(dp(8), dp(4), dp(8), dp(4));
        btnFull.setOnClickListener(tapFullInline -> v95155OpenChartDialog(activeSym, activeTf));
        bar.addView(btnFull, v95158Lp(-2, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 0, 0));
        chartBox.addView(bar);

        android.widget.TextView tvFoot = text("● " + activeSym + " (" + activeTf + ") yükleniyor…", 10f, android.graphics.Color.rgb(150, 169, 191), false);
        tvFoot.setTypeface(Typeface.MONOSPACE);
        android.view.View inlineCanvas = v95158CreateOfficeChartCanvas(activeSym, activeTf, st, 290, tvFoot);
        chartBox.addView(inlineCanvas, v95158Lp(-1, dp(290), 0f, 6, 0));
        chartBox.addView(tvFoot, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 4, 0));
        return chartBox;
    }

    private void v95153InstallSpartacusCard() {
        android.widget.LinearLayout root = v9544MainRoot();
        if (root == null) return;
        v95157PurgeLegacyClutter();
        final android.content.SharedPreferences sp = getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE);
        final org.json.JSONObject st = v95155ReadSpartacusState(sp);
        android.widget.LinearLayout card = null;
        for (int i = 0; i < root.getChildCount(); i++) {
            android.view.View ch = root.getChildAt(i);
            if ("v95153_spartacus_card".equals(String.valueOf(ch.getTag())) && ch instanceof android.widget.LinearLayout) {
                card = (android.widget.LinearLayout) ch;
                break;
            }
        }
        if (card == null) {
            card = new android.widget.LinearLayout(this);
            card.setTag("v95153_spartacus_card");
            card.setOrientation(android.widget.LinearLayout.VERTICAL);
            card.setPadding(dp(11), dp(11), dp(11), dp(12));
            v95155CardBg = new android.graphics.drawable.GradientDrawable();
            v95155CardBg.setCornerRadius(dp(14));
            v95155CardBg.setColor(android.graphics.Color.rgb(11, 16, 27));
            v95155CardBg.setStroke(dp(1), android.graphics.Color.rgb(36, 50, 70));
            card.setBackground(v95155CardBg);
            root.addView(card, 0, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 0, 0));
        } else if (v95155CardBg == null && card.getBackground() instanceof android.graphics.drawable.GradientDrawable) {
            v95155CardBg = (android.graphics.drawable.GradientDrawable) card.getBackground();
        }
        card.setVisibility(android.view.View.VISIBLE);
        final android.widget.ScrollView svKeep = v9544MainScroll();
        final int keepScrollY = svKeep != null ? svKeep.getScrollY() : 0;
        card.removeAllViews();

        if (st.length() == 0 || !st.has("cfg")) {
            v95155EnsureTheaterAnim(false);
            android.widget.LinearLayout setupHead = new android.widget.LinearLayout(this);
            setupHead.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            setupHead.setGravity(Gravity.CENTER_VERTICAL);
            setupHead.addView(v95158BuildCrestView());
            android.widget.LinearLayout setupTitles = new android.widget.LinearLayout(this);
            setupTitles.setOrientation(android.widget.LinearLayout.VERTICAL);
            setupTitles.addView(text("SPARTACUS", 17f, android.graphics.Color.rgb(243, 247, 255), true));
            setupTitles.addView(text("KOMUTA MERKEZİ · APK v" + BrainHubClient.LOCAL_APK_VERSION, 10.5f, android.graphics.Color.rgb(245, 185, 66), true));
            setupHead.addView(setupTitles, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
            card.addView(setupHead);

            card.addView(text("PC bağlantısı bekleniyor. Telefon emir göndermez — tüm işlemler güvenli PC motorunda çalışır.", 12f, android.graphics.Color.rgb(148, 163, 184), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));
            v95156InstallUpdateBanner(card, sp, st);

            android.widget.LinearLayout setupRow1 = new android.widget.LinearLayout(this);
            setupRow1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            Button btnPair = v95157Btn("PC Bağlantısı", android.graphics.Color.rgb(23, 37, 84), android.graphics.Color.rgb(59, 130, 246), android.graphics.Color.WHITE, 12f);
            btnPair.setOnClickListener(tapPair58 -> v9576ShowAutoSettings());
            Button btnRetry = v95157Btn("Bağlan / Yenile", android.graphics.Color.rgb(15, 46, 36), android.graphics.Color.rgb(54, 212, 154), android.graphics.Color.WHITE, 12f);
            btnRetry.setOnClickListener(tapRetry58 -> v95155ManualRefresh(sp));
            setupRow1.addView(btnPair, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 6));
            setupRow1.addView(btnRetry, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
            card.addView(setupRow1, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

            android.widget.LinearLayout setupRow2 = new android.widget.LinearLayout(this);
            setupRow2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            Button btnApiSetup = v95157Btn("PC & API Araçları", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(51, 65, 85), android.graphics.Color.WHITE, 12f);
            btnApiSetup.setOnClickListener(tapApiSetup58 -> v95157OpenApiAndToolsDialog(sp));
            Button btnUpdSetup = v95157Btn("Güncelleme", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(51, 65, 85), android.graphics.Color.WHITE, 12f);
            btnUpdSetup.setOnClickListener(tapUpdSetup58 -> v95156OpenUpdateDialog(sp, st));
            setupRow2.addView(btnApiSetup, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 6));
            setupRow2.addView(btnUpdSetup, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
            card.addView(setupRow2, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));
            if (svKeep != null && keepScrollY > 0) { svKeep.scrollTo(0, keepScrollY); svKeep.post(() -> { if (svKeep.getScrollY() != keepScrollY) svKeep.scrollTo(0, keepScrollY); }); }
            return;
        }

        final org.json.JSONObject cfg = st.optJSONObject("cfg") == null ? new org.json.JSONObject() : st.optJSONObject("cfg");
        final org.json.JSONObject stats = st.optJSONObject("stats");
        final org.json.JSONObject testSt = stats == null ? null : (stats.optJSONObject("TEST") != null ? stats.optJSONObject("TEST") : stats.optJSONObject("test"));
        final org.json.JSONObject liveSt = stats == null ? null : (stats.optJSONObject("LIVE") != null ? stats.optJSONObject("LIVE") : stats.optJSONObject("live"));
        final org.json.JSONObject allSt = stats == null ? null : (stats.optJSONObject("ALL") != null ? stats.optJSONObject("ALL") : stats.optJSONObject("all"));
        final org.json.JSONArray open = st.optJSONArray("open");
        final org.json.JSONObject top3Arena = st.optJSONObject("top3Arena");
        final org.json.JSONObject tel = st.optJSONObject("telemetry");
        final org.json.JSONObject evCal = st.optJSONObject("evCalibration");
        final org.json.JSONObject jev = st.optJSONObject("jev");
        final org.json.JSONObject jevLive = st.optJSONObject("jevLive");

        String mode = st.optString("mode", "?");
        boolean armed = st.optBoolean("armed", false);
        boolean activeNow = st.optBoolean("active", armed);
        final boolean liveOn = cfg.optBoolean("live", false), testOn = cfg.optBoolean("test", false);
        final boolean longOn = cfg.optBoolean("longEnabled", true), shortOn = cfg.optBoolean("shortEnabled", true);
        final boolean cmdOn = cfg.optBoolean("commanderScan", true);
        int openCount = open == null ? 0 : open.length();
        v95155EnsureTheaterAnim(activeNow || openCount > 0);

        // 1) BESPOKE SPARTACUS CREST MASTHEAD + ARCHITECTURAL 3-COL KPI STRIP
        android.widget.LinearLayout topBar = new android.widget.LinearLayout(this);
        topBar.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.addView(v95158BuildCrestView());

        android.widget.LinearLayout titleCol = new android.widget.LinearLayout(this);
        titleCol.setOrientation(android.widget.LinearLayout.VERTICAL);
        titleCol.addView(text("SPARTACUS", 17f, android.graphics.Color.rgb(243, 247, 255), true));
        String pcVer = st.optString("version", "R2544.268").replace("-SPARTACUS", "");
        titleCol.addView(text(pcVer + " · APK " + BrainHubClient.LOCAL_APK_VERSION + (v95158LastSyncLabel.isEmpty() ? "" : " · " + v95158LastSyncLabel), 9.5f, android.graphics.Color.rgb(150, 169, 191), false));
        topBar.addView(titleCol, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 6));

        String badge = (liveOn && "LIVE".equals(mode) && armed) ? "● CANLI AKTİF"
            : (testOn && "TEST".equals(mode) && armed) ? "● TEST AKTİF"
            : (liveOn ? "● CANLI HAZIR" : testOn ? "● TEST HAZIR" : "● DURAKLATILDI");
        int badgeBg = (liveOn && armed) ? android.graphics.Color.rgb(15, 46, 36)
            : (testOn && armed) ? android.graphics.Color.rgb(23, 37, 84) : android.graphics.Color.rgb(30, 41, 59);
        int badgeTxt = (liveOn && armed) ? android.graphics.Color.rgb(54, 212, 154)
            : (testOn && armed) ? android.graphics.Color.rgb(147, 197, 253) : android.graphics.Color.rgb(203, 213, 225);
        topBar.addView(v95155Pill(badge, badgeBg, badgeTxt));
        card.addView(topBar);

        double margin = cfg.optDouble("marginQuote", 15);
        int lev = cfg.optInt("leverage", 10);
        org.json.JSONObject rw = V95113PcTruth.json(sp.getString("r2544_255_real_wallet", "{}"));
        org.json.JSONObject ac = V95113PcTruth.json(sp.getString("r2544_78_account", "{}"));
        String walVal = rw.optBoolean("ok", false) ? String.format(java.util.Locale.US, "%.2f $", rw.optDouble("walletBalance", 0))
            : (ac.optBoolean("ok", false) ? String.format(java.util.Locale.US, "%.2f $", ac.optDouble("walletBalance", 0)) : "—");
        String freeVal = rw.optBoolean("ok", false) ? String.format(java.util.Locale.US, "%.2f $", rw.optDouble("availableBalance", 0))
            : (ac.optBoolean("ok", false) ? String.format(java.util.Locale.US, "%.2f $", ac.optDouble("availableBalance", 0)) : "—");
        String powVal = String.format(java.util.Locale.US, "%.0f × %dx", margin, lev);

        android.widget.LinearLayout kpiStrip = v95157PanelBox(android.graphics.Color.rgb(17, 25, 39), android.graphics.Color.rgb(36, 50, 70), 10);
        kpiStrip.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        kpiStrip.setPadding(dp(8), dp(8), dp(8), dp(8));

        String[][] kpiCells = {
            { "CÜZDAN", walVal, String.valueOf(android.graphics.Color.rgb(54, 212, 154)) },
            { "SERBEST", freeVal, String.valueOf(android.graphics.Color.rgb(226, 232, 240)) },
            { "İŞLEM GÜCÜ", powVal, String.valueOf(android.graphics.Color.rgb(245, 185, 66)) }
        };
        for (int ki = 0; ki < kpiCells.length; ki++) {
            android.widget.LinearLayout cell = new android.widget.LinearLayout(this);
            cell.setOrientation(android.widget.LinearLayout.VERTICAL);
            cell.addView(text(kpiCells[ki][0], 9f, android.graphics.Color.rgb(138, 153, 175), true));
            android.widget.TextView kv = text(kpiCells[ki][1], 13.5f, Integer.parseInt(kpiCells[ki][2]), true);
            kv.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            cell.addView(kv);
            kpiStrip.addView(cell, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
            if (ki < kpiCells.length - 1) {
                android.view.View sep = new android.view.View(this);
                sep.setBackgroundColor(android.graphics.Color.rgb(36, 50, 70));
                android.widget.LinearLayout.LayoutParams sepLp = new android.widget.LinearLayout.LayoutParams(dp(1), -1);
                sepLp.setMargins(dp(6), dp(2), dp(8), dp(2));
                kpiStrip.addView(sep, sepLp);
            }
        }
        card.addView(kpiStrip, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));
        v95156InstallUpdateBanner(card, sp, st);

        // Left-bordered JEV quote strip
        StringBuilder narr = new StringBuilder();
        if (openCount > 0 && open != null) {
            org.json.JSONObject l0 = open.optJSONObject(0);
            if (l0 != null) {
                narr.append(l0.optString("sym", "").replace("USDT", "")).append(" ")
                    .append(l0.optString("side", "")).append(" (").append(l0.optInt("leverage", lev)).append("x")
                    .append(l0.optBoolean("top3Arena", false) ? " Top-3" : "").append(") ")
                    .append(v95155R(l0.optDouble("pnlR", 0))).append(" · ").append(l0.optString("stopPhase", "KORUMA"));
            }
        } else if (!activeNow) {
            narr.append("Motor duraklatılmış. Canlı Başlat veya Test tuşuyla 5 dişli radar devreye girer.");
        } else {
            org.json.JSONObject lv = jevLive == null ? null : jevLive.optJSONObject("lastVerdict");
            if (lv != null && !lv.optString("sym", "").isEmpty()) {
                String gateR = lv.optString("gateReason", "");
                String rTxt = !gateR.isEmpty() ? v95155SkipTr(gateR) : (lv.optString("reason", "").isEmpty() ? "" : v95155SkipTr(lv.optString("reason", "")));
                narr.append("Son tarama: ").append(lv.optString("sym", "")).append(" → ").append(lv.optString("decision", "BEKLİYOR"))
                    .append(rTxt.isEmpty() ? "" : " (" + rTxt + ")");
            } else {
                narr.append("5 dişli canlı tarama + 03:00 kapanış & fonlama kalkanı devrede.");
            }
        }
        android.widget.LinearLayout quoteWrap = new android.widget.LinearLayout(this);
        quoteWrap.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        quoteWrap.setBackgroundColor(android.graphics.Color.rgb(17, 25, 39));
        android.view.View quoteAccent = new android.view.View(this);
        quoteAccent.setBackgroundColor(android.graphics.Color.rgb(245, 185, 66));
        quoteWrap.addView(quoteAccent, new android.widget.LinearLayout.LayoutParams(dp(3), -1));
        android.widget.TextView tvNarr = text(narr.toString(), 11f, android.graphics.Color.rgb(219, 234, 254), false);
        tvNarr.setPadding(dp(9), dp(7), dp(9), dp(7));
        quoteWrap.addView(tvNarr, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
        card.addView(quoteWrap, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        // 2) VISIBLE ANIMATED 5-GEAR MECHANISM STRIP (explicit dp(104) height — never crushed to 0px!)
        int emerald = android.graphics.Color.rgb(54, 212, 154);
        int gold = android.graphics.Color.rgb(245, 185, 66);
        int sky = android.graphics.Color.rgb(86, 196, 238);
        int slate = android.graphics.Color.rgb(148, 163, 184);
        int trigN = tel == null ? 0 : tel.optInt("top3Triggers", 0);
        int scanN = tel == null ? 0 : tel.optInt("scans", 0);
        int instBlk = tel == null ? 0 : tel.optInt("institutionalBlocks", 0);
        int jevOkC = jev != null ? jev.optInt("okC", 0) : (jevLive != null ? jevLive.optInt("okCalls", 0) : 0);
        String[] gTitles = {"1. RADAR", "2. YAPI", "3. KALKAN", "4. JEV " + lev + "x", "5. KORUMA"};
        String[] gSubs = {
            trigN > 0 ? (trigN + " tetik") : (scanN + " tarama"),
            st.optJSONArray("universe") != null ? (st.optJSONArray("universe").length() + " coin") : "1m/5m/15m",
            instBlk + " tuzak ret",
            jevOkC + " onay",
            openCount > 0 ? (openCount + " korunan") : "+1.05R kilit"
        };
        int[] gCols = {
            activeNow ? emerald : slate,
            activeNow ? sky : slate,
            instBlk > 0 ? gold : emerald,
            cfg.optBoolean("jevEnabled", true) ? emerald : slate,
            openCount > 0 ? gold : emerald
        };
        android.view.View gearCanvas = v95155BuildGearCanvas(gTitles, gSubs, gCols, st);
        card.addView(gearCanvas, v95158Lp(-1, dp(104), 0f, 8, 0));

        // 3) DISCIPLINED 2-ROW ARCHITECTURAL CONTROL DECK (ZERO TRUNCATION!)
        android.widget.LinearLayout row1 = new android.widget.LinearLayout(this);
        row1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLive = v95157Btn(
            liveOn ? "■ Canlıyı Durdur" : "▶ Canlı Başlat",
            liveOn ? android.graphics.Color.rgb(59, 18, 25) : android.graphics.Color.rgb(15, 46, 36),
            liveOn ? android.graphics.Color.rgb(255, 107, 121) : android.graphics.Color.rgb(54, 212, 154),
            android.graphics.Color.rgb(248, 250, 252), 11.5f
        );
        bLive.setOnClickListener(tapLive58 -> v95153ToggleLive(sp, cfg, testSt));
        Button bTest = v95157Btn(
            testOn ? "● Test Açık" : "● Test",
            testOn ? android.graphics.Color.rgb(19, 37, 34) : android.graphics.Color.rgb(23, 35, 52),
            testOn ? android.graphics.Color.rgb(54, 212, 154) : android.graphics.Color.rgb(46, 64, 87),
            testOn ? android.graphics.Color.rgb(167, 243, 208) : android.graphics.Color.rgb(203, 213, 225), 11f
        );
        bTest.setOnClickListener(tapTest58 -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("test", !testOn); v95153Send(sp, p, "SPARTACUS TEST: " + (!testOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bCfg = v95157Btn("Ayarlar", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(46, 64, 87), android.graphics.Color.rgb(226, 232, 240), 11f);
        bCfg.setOnClickListener(tapCfg58 -> v95153ConfigDialog(sp, cfg));
        Button bRef = v95157Btn("Yenile", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(46, 64, 87), android.graphics.Color.rgb(226, 232, 240), 11f);
        bRef.setOnClickListener(tapRef58 -> v95155ManualRefresh(sp));
        row1.addView(bLive, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1.45f, 0, 5));
        row1.addView(bTest, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.85f, 0, 5));
        row1.addView(bCfg, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.90f, 0, 5));
        row1.addView(bRef, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.80f, 0, 0));
        card.addView(row1, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        android.widget.LinearLayout row2 = new android.widget.LinearLayout(this);
        row2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLong = v95157Btn(
            longOn ? "● Long" : "○ Long",
            longOn ? android.graphics.Color.rgb(18, 38, 32) : android.graphics.Color.rgb(17, 24, 36),
            longOn ? android.graphics.Color.rgb(54, 212, 154) : android.graphics.Color.rgb(36, 50, 70),
            longOn ? android.graphics.Color.rgb(209, 250, 229) : android.graphics.Color.rgb(100, 116, 139), 10.5f
        );
        bLong.setPadding(dp(3), dp(8), dp(3), dp(8));
        bLong.setOnClickListener(tapLong58 -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("longEnabled", !longOn); v95153Send(sp, p, "LONG: " + (!longOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });

        Button bShort = v95157Btn(
            shortOn ? "● Short" : "○ Short",
            shortOn ? android.graphics.Color.rgb(43, 20, 25) : android.graphics.Color.rgb(17, 24, 36),
            shortOn ? android.graphics.Color.rgb(255, 107, 121) : android.graphics.Color.rgb(36, 50, 70),
            shortOn ? android.graphics.Color.rgb(255, 228, 230) : android.graphics.Color.rgb(100, 116, 139), 10.5f
        );
        bShort.setPadding(dp(3), dp(8), dp(3), dp(8));
        bShort.setOnClickListener(tapShort58 -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("shortEnabled", !shortOn); v95153Send(sp, p, "SHORT: " + (!shortOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });

        Button bCmd = v95157Btn(
            cmdOn ? "● Komutan" : "○ Komutan",
            cmdOn ? android.graphics.Color.rgb(21, 35, 56) : android.graphics.Color.rgb(17, 24, 36),
            cmdOn ? android.graphics.Color.rgb(120, 191, 255) : android.graphics.Color.rgb(36, 50, 70),
            cmdOn ? android.graphics.Color.rgb(219, 234, 254) : android.graphics.Color.rgb(100, 116, 139), 10.2f
        );
        bCmd.setPadding(dp(3), dp(8), dp(3), dp(8));
        bCmd.setOnClickListener(tapCmd58 -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("commanderScan", !cmdOn); v95153Send(sp, p, "Komutan Tarama: " + (!cmdOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });

        Button bApiTools = v95157Btn("PC & API", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(46, 64, 87), android.graphics.Color.rgb(203, 213, 225), 10.2f);
        bApiTools.setPadding(dp(3), dp(8), dp(3), dp(8));
        bApiTools.setOnClickListener(tapApi58 -> v95157OpenApiAndToolsDialog(sp));

        Button bUpd = v95157Btn("Güncelle", android.graphics.Color.rgb(23, 35, 52), android.graphics.Color.rgb(46, 64, 87), android.graphics.Color.rgb(203, 213, 225), 10.2f);
        bUpd.setPadding(dp(3), dp(8), dp(3), dp(8));
        bUpd.setOnClickListener(tapUpd58 -> v95156OpenUpdateDialog(sp, st));

        row2.addView(bLong, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.95f, 0, 4));
        row2.addView(bShort, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.95f, 0, 4));
        row2.addView(bCmd, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1.15f, 0, 4));
        row2.addView(bApiTools, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1.00f, 0, 4));
        row2.addView(bUpd, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0.95f, 0, 0));
        card.addView(row2, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));

        // 4) BESPOKE OPEN POSITIONS COCKPIT
        android.widget.LinearLayout openBox = v95157PanelBox(
            android.graphics.Color.rgb(17, 25, 39),
            openCount > 0 ? gold : android.graphics.Color.rgb(36, 50, 70),
            12
        );
        openBox.addView(text("AÇIK SPARTACUS POZİSYONLARI (" + openCount + "/" + cfg.optInt("maxPositions", 2) + ")", 12f, android.graphics.Color.rgb(230, 238, 251), true));
        if (openCount == 0) {
            openBox.addView(text("Açık pozisyon yok — Top-3 (1 slot yedekli) ve 15dk Komutan 5 dişli taramada.", 11.5f, android.graphics.Color.rgb(148, 163, 184), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 4, 0));
        } else if (open != null) {
            for (int posIdx = 0; posIdx < open.length(); posIdx++) {
                final org.json.JSONObject lotObj = open.optJSONObject(posIdx);
                if (lotObj == null) continue;
                final String lSym = lotObj.optString("sym", "");
                String lSide = lotObj.optString("side", "");
                int lLev = lotObj.optInt("leverage", lev);
                double lMargin = lotObj.optDouble("marginQuote", margin);
                double notional = lLev * lMargin;
                double pnlPct = lotObj.optDouble("pnlPct", 0);
                double roiPct = pnlPct * lLev;
                double estUsd = notional * (pnlPct / 100.0);
                double pnlR = lotObj.optDouble("pnlR", 0);
                double mfeR = lotObj.optDouble("mfeR", 0);
                boolean isT3 = l.optBoolean ? false : false;
                isT3 = lotObj.optBoolean("top3Arena", false);
                String phase = lotObj.optString("stopPhase", "KORUMA");
                int pCol = pnlR >= 0 ? android.graphics.Color.rgb(54, 212, 154) : android.graphics.Color.rgb(255, 107, 121);

                android.widget.LinearLayout lotWrap = new android.widget.LinearLayout(this);
                lotWrap.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                lotWrap.setBackgroundColor(android.graphics.Color.rgb(13, 20, 32));
                android.view.View lotSpine = new android.view.View(this);
                lotSpine.setBackgroundColor(pCol);
                lotWrap.addView(lotSpine, new android.widget.LinearLayout.LayoutParams(dp(3), -1));

                android.widget.LinearLayout lotBody = new android.widget.LinearLayout(this);
                lotBody.setOrientation(android.widget.LinearLayout.VERTICAL);
                lotBody.setPadding(dp(9), dp(8), dp(8), dp(8));

                android.widget.LinearLayout rowHead = new android.widget.LinearLayout(this);
                rowHead.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                rowHead.setGravity(Gravity.CENTER_VERTICAL);
                rowHead.addView(v95155Pill(("LONG".equals(lSide) ? "▲ " : "▼ ") + lSym.replace("USDT", "") + " " + lSide,
                    "LONG".equals(lSide) ? android.graphics.Color.rgb(15, 46, 36) : android.graphics.Color.rgb(59, 18, 25), android.graphics.Color.WHITE), v95158Lp(-2, -2, 0f, 0, 5));
                rowHead.addView(v95155Pill(lLev + "x KALDIRAÇ", android.graphics.Color.rgb(75, 46, 12), gold), v95158Lp(-2, -2, 0f, 0, 5));
                rowHead.addView(v95155Pill(isT3 ? "⚡ TOP-3" : "🧭 STANDART", android.graphics.Color.rgb(23, 35, 52), sky), v95158Lp(-2, -2, 0f, 0, 0));
                lotBody.addView(rowHead);

                android.widget.TextView pnlTv = text(String.format(java.util.Locale.US, "%+.2f $ (%+.1f%% ROI)  ·  %s  ·  Tepe %s",
                    estUsd, roiPct, v95155R(pnlR), v95155R(mfeR)), 13.5f, pCol, true);
                pnlTv.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                lotBody.addView(pnlTv, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 5, 0));

                double ePx = lotObj.optDouble("entry", Double.NaN), mk = lotObj.optDouble("curPx", Double.NaN), stPx = lotObj.optDouble("stop", Double.NaN), tpPx = lotObj.optDouble("target", Double.NaN);
                String liqStr = "";
                org.json.JSONObject liqObj = lotObj.optJSONObject("liquidation");
                if (liqObj != null && liqObj.optBoolean("current", false) && "BINANCE_POSITION_RISK_V3".equals(liqObj.optString("source", "")) && liqObj.optDouble("liquidationPrice", 0) > 0) {
                    liqStr = " · Lik " + v95155Px(liqObj.optDouble("liquidationPrice", 0));
                }
                lotBody.addView(text(String.format(java.util.Locale.US, "Büyüklük: %.0f USDT (Marj %.0f $ × %dx) · %s\nGiriş %s → Anlık %s · Stop %s (%s) · Hedef %s%s",
                    notional, lMargin, lLev, lotObj.optString("stopBasis", lotObj.optString("setup", "—")),
                    v95155Px(ePx), v95155Px(mk), v95155Px(stPx), phase, v95155Px(tpPx), liqStr),
                    10.5f, android.graphics.Color.rgb(191, 219, 254), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 3, 0));

                int curStage = 0;
                if (phase.contains("YARI")) curStage = 1;
                else if (phase.contains("BASABAS")) curStage = 2;
                else if (phase.contains("KILIT") || phase.contains("RATCHET") || mfeR >= 1.05) curStage = 3;
                if (phase.contains("IZ") || phase.contains("TRAIL") || mfeR >= 1.50) curStage = 4;
                lotBody.addView(v95158BuildRailCanvas(curStage, mfeR, pnlR, pCol), v95158Lp(-1, dp(34), 0f, 4, 0));

                Button bPosFocus = v95157Btn("Grafiğe Odaklan: " + lSym.replace("USDT", "") + " 15dk", android.graphics.Color.rgb(23, 35, 52), sky, android.graphics.Color.rgb(224, 242, 254), 10.5f);
                bPosFocus.setPadding(dp(8), dp(6), dp(8), dp(6));
                bPosFocus.setOnClickListener(tapPosFocus -> {
                    v95158SelectedChartSym = lSym;
                    v95158SelectedChartTf = "15m";
                    v95158UserPickedChartSym = true;
                    try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
                });
                lotBody.addView(bPosFocus, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 4, 0));

                lotWrap.addView(lotBody, v95158Lp(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f, 0, 0));
                openBox.addView(lotWrap, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));
            }
        }
        card.addView(openBox, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        // 5) INLINE OFFICE CALLOUT CHART AREA (EXACT SCREENSHOT 5 REPLICA)
        card.addView(v95158BuildInlineChartBox(st, sp), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        // 6) CLEAN 6-TAB SCROLLABLE PILL DECK
        final int activeTab = Math.max(0, Math.min(V95155_TAB_LABELS.length - 1, sp.getInt("v95155_tab", 0)));
        android.widget.HorizontalScrollView hsv = new android.widget.HorizontalScrollView(this);
        hsv.setHorizontalScrollBarEnabled(false);
        android.widget.LinearLayout tabRow = new android.widget.LinearLayout(this);
        tabRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        for (int ti = 0; ti < V95155_TAB_LABELS.length; ti++) {
            final int tabIdx = ti;
            boolean selTab = (ti == activeTab);
            Button tb = v95157Btn(
                V95155_TAB_LABELS[ti],
                selTab ? android.graphics.Color.rgb(29, 41, 61) : android.graphics.Color.rgb(17, 25, 39),
                selTab ? gold : android.graphics.Color.rgb(36, 50, 70),
                selTab ? gold : android.graphics.Color.rgb(203, 213, 225), 10.5f
            );
            tb.setPadding(dp(11), dp(7), dp(11), dp(7));
            tb.setOnClickListener(tapTab58 -> {
                sp.edit().putInt("v95155_tab", tabIdx).apply();
                try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
            });
            tabRow.addView(tb, v95158Lp(-2, -2, 0f, 0, 5));
        }
        hsv.addView(tabRow);
        card.addView(hsv, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        android.widget.LinearLayout panel = v95157PanelBox(android.graphics.Color.rgb(17, 25, 39), android.graphics.Color.rgb(36, 50, 70), 12);
        android.widget.LinearLayout.LayoutParams pGap = v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0);

        if (activeTab == 0) {
            if (top3Arena != null) {
                StringBuilder t3 = new StringBuilder("⚡ TOP-3 ARENA CANLI NÖBETÇİ");
                if (top3Arena.optBoolean("slotReservedForTop3", false)) t3.append(" · [1 SLOT VIP AYRILDI]");
                org.json.JSONArray at3 = top3Arena.optJSONArray("activeTop3");
                if (at3 != null && at3.length() > 0) {
                    for (int ai = 0; ai < at3.length(); ai++) {
                        org.json.JSONObject ax = at3.optJSONObject(ai); if (ax == null) continue;
                        t3.append("\n#").append(ax.optInt("rank", ai + 1)).append(" ").append(ax.optString("sym", "").replace("USDT", ""))
                          .append(String.format(java.util.Locale.US, " %+.1f%%", ax.optDouble("chg24", 0)))
                          .append(" · ").append(ax.optBoolean("triggered", false) ? ("🔥 " + ax.optString("agent", "") + " " + ax.optString("side", "")) : ax.optString("summaryTr", "izleniyor"));
                    }
                } else {
                    t3.append("\nCanlı 1sn !ticker@arr akışı bekleniyor.");
                }
                panel.addView(text(t3.toString(), 11f, gold, false));
            }
            org.json.JSONObject jSrc = jev != null ? jev : jevLive;
            if (jSrc != null) {
                int jCalls = jSrc.has("calls") ? jSrc.optInt("calls", 0) : 0;
                int jOk = jSrc.has("okC") ? jSrc.optInt("okC", 0) : jSrc.optInt("okCalls", 0);
                int jRej = jSrc.has("rej") ? jSrc.optInt("rej", 0) : jSrc.optInt("rejects", 0);
                String jQuote = jSrc.optString("quote", "Top 6 + Aday avı devrede.");
                StringBuilder jb = new StringBuilder("🛡 JEV KOMUTANI · " + (jSrc.optBoolean("ok", false) ? "KOMUTA AKTİF" : "YEDEKTE"));
                jb.append(" · karar ").append(jOk).append("/").append(jCalls).append(" · ret ").append(jRej);
                if (jSrc.has("rem") && !jSrc.isNull("rem")) jb.append(String.format(java.util.Locale.US, " · bütçe %.3f $", jSrc.optDouble("rem", 0)));
                else if (jSrc.has("remainingUsd") && !jSrc.isNull("remainingUsd")) jb.append(String.format(java.util.Locale.US, " · bütçe %.3f $", jSrc.optDouble("remainingUsd", 0)));
                org.json.JSONObject lv = jSrc.optJSONObject("lastVerdict");
                if (lv != null && !lv.optString("sym", "").isEmpty()) {
                    jb.append("\nSon hüküm: ").append(lv.optString("sym", "")).append(" → ").append(lv.optString("decision", ""))
                      .append(lv.has("p1R") && !lv.isNull("p1R") ? String.format(java.util.Locale.US, " · p1R %.2f · EV %+.2fR", lv.optDouble("p1R", 0), lv.optDouble("evR", 0)) : "");
                }
                jb.append("\n“").append(jQuote).append("”");
                panel.addView(text(jb.toString(), 11f, android.graphics.Color.rgb(255, 228, 181), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
            }
            org.json.JSONArray gears = st.optJSONArray("gears");
            if (gears != null && gears.length() > 0) {
                StringBuilder gb = new StringBuilder("⚙ 8 ÇARK CANLI DURUMU");
                for (int gi = 0; gi < gears.length(); gi++) {
                    org.json.JSONObject gItem = gears.optJSONObject(gi); if (gItem == null) continue;
                    gb.append("\n").append(gItem.optBoolean("ok", false) ? "✓ " : "• ").append(gi + 1).append(". ").append(gItem.optString("ad", gItem.optString("id", ""))).append(": ").append(gItem.optString("ozet", "—"));
                }
                panel.addView(text(gb.toString(), 10.5f, android.graphics.Color.rgb(167, 243, 208), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
            }
            Button bGuideTab = v95157Btn("SPARTACUS 5 Dişli Rehberini Aç", android.graphics.Color.rgb(23, 35, 52), gold, gold, 11f);
            bGuideTab.setOnClickListener(tapGuide58 -> v95155GuideDialog(st));
            panel.addView(bGuideTab, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
        } else if (activeTab == 1) {
            org.json.JSONObject lc = st.optJSONObject("lastChart");
            org.json.JSONObject hc = lc == null ? null : lc.optJSONObject("humanChart");
            org.json.JSONObject ch = st.optJSONObject("chart");
            if (lc != null && hc != null) {
                final String cSym = lc.optString("sym", "—");
                String cLine = "📈 İNSAN GÖZÜ GRAFİK OKUMA: " + cSym
                    + (lc.optString("setup", "").isEmpty() ? "" : " · " + lc.optString("side", "") + " " + lc.optString("setup", ""))
                    + "\nOB: " + (hc.optJSONArray("orderBlocks") == null ? 0 : hc.optJSONArray("orderBlocks").length())
                    + " · FVG: " + (hc.optJSONArray("fvg") == null ? 0 : hc.optJSONArray("fvg").length())
                    + " · Formasyon: " + (hc.optJSONArray("formations") == null ? 0 : hc.optJSONArray("formations").length());
                panel.addView(text(cLine, 11f, android.graphics.Color.rgb(159, 227, 255), false));
                Button bc = v95157Btn(cSym + " Ofis Grafiğini Tam Ekran Aç", android.graphics.Color.rgb(23, 35, 52), sky, android.graphics.Color.WHITE, 11f);
                bc.setOnClickListener(tapLastChart58 -> v95155OpenChartDialog(cSym, "15m"));
                panel.addView(bc, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));
            } else if (ch != null) {
                final String cSym = ch.optString("sym", "BTC");
                panel.addView(text("📈 İNSAN GÖZÜ GRAFİK OKUMA: " + cSym + " · OB " + ch.optInt("ob", 0) + " · FVG " + ch.optInt("fvg", 0) + " · BOS " + ch.optString("bos", "—"), 11f, android.graphics.Color.rgb(159, 227, 255), false));
            }
            org.json.JSONArray uni = st.optJSONArray("universe");
            panel.addView(text("🎯 TOP 6 + ADAY RADARI (" + (uni == null ? 0 : uni.length()) + " coin · dokun = grafik)", 11.5f, gold, true), pGap);
            if (uni != null && uni.length() > 0) {
                for (int ui = 0; ui < Math.min(16, uni.length()); ui++) {
                    org.json.JSONObject uItem = uni.optJSONObject(ui); if (uItem == null) continue;
                    final String uSym = uItem.optString("sym", "");
                    String tier = uItem.optString("tier", "");
                    String tag = "TOP6".equals(tier) ? "TOP6" : ("ADAY".equals(tier) ? "ADAY" : "VOL");
                    String why = !uItem.optString("setup", "").isEmpty() && !"null".equals(uItem.optString("setup", ""))
                        ? (uItem.optString("side", "") + " " + uItem.optString("setup", ""))
                        : v95155SkipTr(uItem.optString("skipReason", ""));
                    Button rowBtn = v95157Btn(
                        String.format(java.util.Locale.US, "[%s #%d] %s %+.1f%% · %s", tag, uItem.optInt("rank", ui + 1), uSym.replace("USDT", ""), uItem.optDouble("chg24", 0), why),
                        android.graphics.Color.rgb(22, 31, 48), android.graphics.Color.rgb(42, 58, 86), android.graphics.Color.rgb(226, 232, 240), 10.5f
                    );
                    rowBtn.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                    rowBtn.setOnClickListener(tapUniChart58 -> v95155OpenChartDialog(uSym, "15m"));
                    panel.addView(rowBtn, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 4, 0));
                }
            }
        } else if (activeTab == 2) {
            StringBuilder eb = new StringBuilder("🛡 EV KAPISI & TÜM GÜVENLİK KALKANLARI");
            if (evCal != null) {
                eb.append(String.format(java.util.Locale.US, "\nEV Kapısı: WIN %.2fR · minEV %+.2fR · minGüven %.2f",
                    evCal.optDouble("winR", 1.25), evCal.optDouble("minEvR", 0.05), evCal.optDouble("minConfidence", 0.04)));
                org.json.JSONObject sh = evCal.optJSONObject("shadowCalibration");
                if (sh != null) eb.append("\nEmpirical Bayes: ").append(sh.optInt("samples", sh.optInt("resolvedSamples", 0))).append(" örnek");
                org.json.JSONObject rg = evCal.optJSONObject("earlyExitRegret");
                if (rg != null) eb.append(" · Erken Çıkış Pişmanlığı: ").append(rg.optInt("n", rg.optInt("regretCount", 0))).append(" işlem");
            }
            if (tel != null) {
                eb.append("\n\n⚙ CANLI MOTOR SAYAÇLARI")
                  .append("\nTarama: ").append(tel.optInt("scans", 0)).append(" · Kurulum: ").append(tel.optInt("setupsFound", 0))
                  .append(" · Top-3 Tetik: ").append(tel.optInt("top3Triggers", 0)).append(" · Top-3 Giriş: ").append(tel.optInt("top3Entries", 0))
                  .append("\nFeyk Kalkanı: ").append(tel.optInt("fakeMoveShields", 0))
                  .append(" · 03:00 Kalkanı: ").append(tel.optInt("dailyCloseBlocks", 0) + tel.optInt("fundingSettlementBlocks", 0))
                  .append(" · Kurumsal Ret: ").append(tel.optInt("institutionalBlocks", 0))
                  .append("\nStop Taşıma: ").append(tel.optInt("stopMoves", 0))
                  .append(" · Kısmi Kâr: ").append(tel.optInt("partialTps", 0))
                  .append(" · Maker/Taker: ").append(tel.optInt("makerFills", 0)).append("/").append(tel.optInt("marketFills", 0));
                org.json.JSONObject blk = tel.optJSONObject("blocked");
                if (blk != null && blk.length() > 0) {
                    eb.append("\n\n⛔ ENGEL SAYILARI");
                    java.util.Iterator<String> ks = blk.keys();
                    while (ks.hasNext()) {
                        String bKey = ks.next();
                        int cnt = blk.optInt(bKey, 0);
                        if (cnt > 0) eb.append("\n• ").append(v95155SkipTr(bKey)).append(": ").append(cnt);
                    }
                }
            } else {
                eb.append("\nTam telemetri için Yenile butonuna basın.");
            }
            panel.addView(text(eb.toString(), 11f, android.graphics.Color.rgb(191, 219, 254), false));
        } else if (activeTab == 3) {
            org.json.JSONArray ags = st.optJSONArray("agents");
            if (ags != null && ags.length() > 0) {
                StringBuilder ab = new StringBuilder("🤖 AJANLAR & OFİS ÇALIŞANLARI (" + ags.length() + ")");
                for (int gi = 0; gi < ags.length(); gi++) {
                    org.json.JSONObject ag = ags.optJSONObject(gi); if (ag == null) continue;
                    ab.append("\n• ").append(ag.optString("rol", ag.optString("id", "")))
                      .append(" [").append(ag.optString("durum", "")).append("] — ").append(ag.optString("not", ""));
                }
                panel.addView(text(ab.toString(), 11f, android.graphics.Color.rgb(226, 232, 240), false));
            }
            org.json.JSONObject cm = st.optJSONObject("committeeTable") != null ? st.optJSONObject("committeeTable") : st.optJSONObject("committee");
            if (cm != null) {
                StringBuilder cb = new StringBuilder("🏛️ ÜCRETSİZ MODEL MASASI: " + cm.optInt("healthy", 0) + "/" + cm.optInt("total", 0) + " sağlıklı");
                org.json.JSONArray ms = cm.optJSONArray("models");
                if (ms != null) {
                    cb.append("\n");
                    for (int mi = 0; mi < Math.min(18, ms.length()); mi++) {
                        org.json.JSONObject mItem = ms.optJSONObject(mi); if (mItem == null) continue;
                        if (mi > 0) cb.append(" · ");
                        boolean okM = mItem.has("healthy") ? mItem.optBoolean("healthy", false) : mItem.optBoolean("ok", false);
                        cb.append(okM ? "✓" : "×").append(mItem.optString("id", ""));
                    }
                }
                org.json.JSONObject lvCm = cm.optJSONObject("lastVote") != null ? cm.optJSONObject("lastVote") : cm.optJSONObject("last");
                if (lvCm != null) cb.append("\nSon oy: ").append(lvCm.optString("sym", "")).append(" → ").append(lvCm.optString("majority", lvCm.optString("maj", "—")))
                    .append(" (").append(lvCm.optInt("approve", lvCm.optInt("app", 0))).append("/").append(lvCm.optInt("voters", lvCm.optInt("n", 0))).append(")");
                panel.addView(text(cb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
            }
        } else if (activeTab == 4) {
            StringBuilder sb = new StringBuilder("📊 DÜRÜSTLÜK KARNELERİ\n");
            sb.append(v95155StatLine("TEST", testSt)).append("\n");
            sb.append(v95155StatLine("CANLI", liveSt));
            if (allSt != null) sb.append("\n").append(v95155StatLine("TÜMÜ", allSt));
            org.json.JSONObject bySide = st.optJSONObject("bySide");
            if (bySide != null) {
                sb.append("\n").append(v95155StatLine("LONG", bySide.optJSONObject("LONG")));
                sb.append("\n").append(v95155StatLine("SHORT", bySide.optJSONObject("SHORT")));
            }
            for (String[] mx : new String[][]{{"byStopBasis", "🧩 STOP TEMELİ MATRİSİ"}, {"byAgent", "⚡ AJAN PERFORMANSI"}, {"bySetup", "📐 KURULUM TİPLERİ"}}) {
                org.json.JSONObject mo = st.optJSONObject(mx[0]);
                if (mo != null && mo.length() > 0) {
                    sb.append("\n\n").append(mx[1]);
                    java.util.Iterator<String> mk = mo.keys();
                    while (mk.hasNext()) {
                        String mKey = mk.next();
                        org.json.JSONObject row = mo.optJSONObject(mKey);
                        if (row != null && row.optInt("n", 0) > 0) sb.append("\n").append(v95155StatLine(mKey, row));
                    }
                }
            }
            org.json.JSONObject kb = st.optJSONObject("knowledge") != null ? st.optJSONObject("knowledge") : st.optJSONObject("kb");
            if (kb != null) sb.append("\n\n📚 Temiz GitHub bilgi: ").append(kb.optInt("usable", 0)).append(" aktif kural (").append(kb.optInt("filteredStubs", kb.optInt("filtered", 0))).append(" boş elendi)");
            panel.addView(text(sb.toString(), 11f, android.graphics.Color.rgb(253, 224, 71), false));
        } else {
            org.json.JSONArray rec = st.optJSONArray("recentTrades");
            if (rec != null && rec.length() > 0) {
                StringBuilder rb = new StringBuilder("💼 SON KAPANAN İŞLEMLER");
                for (int ri = 0; ri < Math.min(8, rec.length()); ri++) {
                    org.json.JSONObject trItem = rec.optJSONObject(ri); if (trItem == null) continue;
                    rb.append("\n• ").append(trItem.optString("sym", "").replace("USDT", "")).append(" ")
                      .append(trItem.optString("side", "")).append(" ")
                      .append(trItem.optInt("leverage", 0) > 0 ? (trItem.optInt("leverage", 0) + "x ") : "")
                      .append("[").append(trItem.optString("why", "")).append("] → ")
                      .append(v95155Usd(trItem.optDouble("netUsd", 0))).append(" (").append(v95155R(trItem.optDouble("rMultiple", 0))).append(")");
                }
                panel.addView(text(rb.toString(), 11f, android.graphics.Color.WHITE, false));
            }
            org.json.JSONArray decs = st.optJSONArray("recentDecisions") != null ? st.optJSONArray("recentDecisions") : st.optJSONArray("decisions");
            if (decs != null && decs.length() > 0) {
                StringBuilder db = new StringBuilder("🧭 SON KARARLAR");
                for (int di = 0; di < Math.min(6, decs.length()); di++) {
                    org.json.JSONObject decItem = decs.optJSONObject(di); if (decItem == null) continue;
                    db.append("\n• ").append(decItem.optString("sym", "")).append(" ").append(decItem.optString("side", ""))
                      .append(" → ").append(decItem.optString("action", decItem.optString("act", "")))
                      .append(" (").append(v95155SkipTr(decItem.optString("reason", decItem.optString("why", "")))).append(")");
                }
                panel.addView(text(db.toString(), 11f, android.graphics.Color.rgb(191, 219, 254), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
            }
            org.json.JSONArray autos = st.optJSONArray("recentAutopsies") != null ? st.optJSONArray("recentAutopsies") : st.optJSONArray("autopsies");
            if (autos != null && autos.length() > 0) {
                StringBuilder ab = new StringBuilder("🧠 SON BEYİN OTOPSİLERİ");
                for (int au = 0; au < Math.min(6, autos.length()); au++) {
                    org.json.JSONObject auItem = autos.optJSONObject(au); if (auItem == null) continue;
                    String txt = auItem.optString("autopsyTr", auItem.optString("txt", ""));
                    ab.append("\n• ").append(txt);
                }
                panel.addView(text(ab.toString(), 11f, android.graphics.Color.rgb(216, 180, 254), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 7, 0));
            }
        }
        card.addView(panel, v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 8, 0));

        String err = st.optString("lastError", st.optString("err", ""));
        if (!err.isEmpty() && !"null".equals(err)) {
            card.addView(text("⚠ " + err, 11f, android.graphics.Color.rgb(248, 113, 113), false), v95158Lp(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 0f, 6, 0));
        }
        if (svKeep != null && keepScrollY > 0) { svKeep.scrollTo(0, keepScrollY); svKeep.post(() -> { if (svKeep.getScrollY() != keepScrollY) svKeep.scrollTo(0, keepScrollY); }); }
    }'''

# Note: fix accidental `l.optBoolean ? false : false;` leftover before writing!
new_bespoke_card = new_bespoke_card.replace('                boolean isT3 = l.optBoolean ? false : false;\n                isT3 = lotObj.optBoolean("top3Arena", false);', '                boolean isT3 = lotObj.optBoolean("top3Arena", false);')

main = main[:card_bounds[0]] + new_bespoke_card + main[card_bounds[1]:]

skip_bounds = method_bounds(main, '    private static String v95155SkipTr(')
if not skip_bounds:
    raise RuntimeError(f'{MARKER} v95155SkipTr bounds not found')

new_skip_tr = r'''    private static String v95155SkipTr(String code) {
        if (code == null || code.isEmpty() || "null".equals(code)) return "beklemede";
        switch (code) {
            case "STOP_OUT_OF_LIMITS": return "Stop çok geniş (geçildi)";
            case "TOP3_AJAN_BEKLENIYOR": return "Top-3 anlık tetik bekliyor";
            case "MIKRO_TUZAK_RISKI": return "Mikro tuzak kalkanı";
            case "BALINA_AKISINA_KARSI": return "Balina / 5m+15m akış kilidi";
            case "MM_DAGITIM_TUZAGI": return "Dağıtım tuzağı engeli";
            case "ZIRVE_YORULMA_TUZAGI": return "24s zirve yorulma / tavan engeli";
            case "GUN_KAPANISI_GECIS_KALKANI":
            case "SPARTACUS_DAILY_CLOSE_ROLLOVER_SHIELD": return "03:00 gün kapanışı geçiş kalkanı";
            case "FONLAMA_KESINTI_KALKANI":
            case "SPARTACUS_SETTLEMENT_OR_FUNDING_SHIELD": return "Fonlama kesintisi kalkanı";
            case "ASIRI_FONLAMA_SIKISMA_TUZAGI": return "Aşırı ters fonlama sıkışma engeli";
            case "FONLAMA_SONRASI_BOSALTMA_TUZAGI": return "Fonlama sonrası boşaltma tuzağı";
            case "GENIS_MAKAS_TICK_ENGELI": return "Geniş makas / kademe sürtünme engeli";
            case "YAPISIZ_YATAY_TUZAK": return "Yapısız 5m+15m yatay testere";
            case "TERS_TREND_ZAYIF_DONUS": return "Üst trende karşı zayıf dönüş";
            case "KARSI_VAKUM_TUZAGI": return "Roket vakumuna karşı zayıf dönüş";
            case "TERS_DUVAR_YAKIN": return "Yakın ters yapısal duvar engeli";
            case "GOXEL_KARSI": return "Goxel çoklu ekran karşı engeli";
            case "TERS_SWEEP_DONUS_ENGELI": return "Ters likidite süpürme dönüş engeli";
            case "LIKIDITE_YEMI_TUZAGI": return "Alınmamış likidite yemi tuzağı";
            case "KURUMSAL_TERS_DONUS": return "Kurumsal ters dönüş kalkanı";
            case "NEGATIF_EV": return "EV < +0.05R engeli";
            case "JEV_BEKLE": return "JEV bekle dedi";
            case "JEV_YOK": return "JEV yanıtı yok";
            case "TOP3_SLOT_AYRILDI": return "1 slot Top-3 için ayrıldı";
            case "SPARTACUS_15M_REENTRY_COOLDOWN": return "Stop sonrası 15dk soğuma";
            case "RET_SOGUMA": return "Aynı mum ret soğuması";
            case "15M_MUM_YENILENDI": return "15dk mum yenilendi";
            case "KURULUM_BEKLENIYOR":
            case "SPARTACUS_NO_SETUP": return "Yapı / kurulum taranıyor";
            default: return code.replace("SPARTACUS_", "").replace('_', ' ');
        }
    }'''
main = main[:skip_bounds[0]] + new_skip_tr + main[skip_bounds[1]:]

if '// ' + MARKER not in main:
    main = main.rstrip('\n') + '\n// ' + MARKER + '\n'
main = replace(
    main,
    '        // V9549_START_UI_LOOP\n        v9549StartUiLoop();\n',
    '        // V9549_START_UI_LOOP\n        v9549StartUiLoop();\n        v95158StartAutoSync(); // ' + MARKER + '\n'
)
main = replace(
    main,
    '        // V9549_STOP_UI_LOOP\n        v9549StopUiLoop();\n',
    '        // V9549_STOP_UI_LOOP\n        v9549StopUiLoop();\n        v95158StopAutoSync(); // ' + MARKER + '\n'
)
main = replace(
    main,
    '        try { v9550NormalizeRecentTradeCardPosition(); } catch (Throwable ignored) {}\n    }',
    '        try { v9550NormalizeRecentTradeCardPosition(); } catch (Throwable ignored) {}\n        try { v95157PurgeLegacyClutter(); } catch (Throwable ignored) {} // ' + MARKER + '\n    }'
)
if '// ' + MARKER not in client:
    client = client.rstrip('\n') + '\n// ' + MARKER + '\n'

MAIN.write_text(main, encoding='utf-8')
CLIENT.write_text(client, encoding='utf-8')

build = re.sub(r'versionCode\s+(\d+)', lambda m: 'versionCode ' + str(int(m.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.155-r2544.268-spartacus-bespoke'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print(MARKER + '_SOURCE_OK')
