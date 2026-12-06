"""R2544.255 APK 9.5.148: SPARTACUS Görsel Strateji Tiyatrosu + Her Şeye Erişim Telefon Komuta Merkezi.

Upgrades the Android APK on top of V95154 (9.5.147):
- Full PC telemetry via GET /live/spartacus + GET /live/real-wallet + live PNG chart viewer GET /chart/png?source=spartacus.
- Animated 5-Gear Visual Strategy Theater Canvas (1. Piyasa Radarı -> 2. Yapı & Grafik -> 3. Kalkan & Akış -> 4. JEV Xx -> 5. Kâr Koruma)
  with breathing border, plain-Turkish "SİSTEM ŞU AN NE YAPIYOR?" narrator, and tap-to-open beginner walkthrough guide.
- Explicit Xx KALDIRAÇ badge, position notional (USDT), lane pill (TOP-3 ARENA / STANDART), 5-stage Profit Protection Rail,
  live entry/mark/stop/target/observed-liq prices, 60s JEV decision log, and one-tap live multi-TF (1m/5m/15m/1h/4h) PNG charts.
- 6 interactive full-access tabs: ÖZET & TOP-3 | RADAR & GRAFİK | KALKAN & EV | AJAN & KURUL | KARNE & BEYİN | İŞLEM & OTOPSİ.
- Direct quick controls: CANLI/DURDUR, TEST, commanderScan, LONG, SHORT, Yenile, Ayarlar, Rehber, Grafik, API->PC, Bölümler.
- R2539 PC-only / fail-closed strictly preserved: GET-only telemetry/charts + /live/spartacus settings only; NEVER calls /live/execute.
"""
from pathlib import Path
import re

APP = Path('/tmp/futures15m-build/Futures15mAlarm')
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
CLIENT = J / 'BrainHubClient.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95155_R2544_255_SPARTACUS_THEATER'


def replace(s, old, new):
    cnt = s.count(old)
    if cnt != 1:
        raise RuntimeError(f'{MARKER} anchor mismatch ({cnt}): {old[:110]}')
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

if 'V95154_R2544_219_SPARTACUS_STUDIO' not in main:
    raise RuntimeError(f'{MARKER} requires V95154')
if MARKER in main or MARKER in client:
    raise RuntimeError(f'{MARKER} already applied')
if 'ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY' not in client:
    raise RuntimeError(f'{MARKER} PC-only boundary missing')

# ------------------------------------------------------------------ 1) BrainHubClient.java: full /live/spartacus + /live/real-wallet + /chart/png (GET only)
client = replace(
    client,
    '    public static JSONObject setSpartacus(Context c, JSONObject body) throws Exception {\n'
    '        check(c);\n'
    '        body.put("source", "APK");\n'
    '        return post(c, "/live/spartacus", body, true);\n'
    '    }\n',
    '    public static JSONObject setSpartacus(Context c, JSONObject body) throws Exception {\n'
    '        check(c);\n'
    '        body.put("source", "APK");\n'
    '        JSONObject out = post(c, "/live/spartacus", body, true);\n'
    '        if (out != null && out.optBoolean("ok", false)) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_spartacus_full", out.toString())\n'
    '                .putLong("r2544_255_spartacus_full_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return out;\n'
    '    }\n'
    '    // ' + MARKER + ': GET-only full SPARTACUS engine status (5-gear metrics, open leverage, matrices, 16-coin radar).\n'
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
    '    }\n'
    '    public static JSONObject realWallet(Context c) throws Exception {\n'
    '        check(c);\n'
    '        JSONObject w = get(c, "/live/real-wallet");\n'
    '        if (w != null && w.has("ok")) {\n'
    '            c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE).edit()\n'
    '                .putString("r2544_255_real_wallet", w.toString())\n'
    '                .putLong("r2544_255_real_wallet_ts", System.currentTimeMillis())\n'
    '                .apply();\n'
    '        }\n'
    '        return w;\n'
    '    }\n'
    '    public static void refreshSpartacusRich(Context c) {\n'
    '        if (c == null || !configured(c)) return;\n'
    '        SharedPreferences sp = c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);\n'
    '        long now = System.currentTimeMillis();\n'
    '        if (now - sp.getLong("r2544_255_spartacus_full_ts", 0L) >= 8000L) {\n'
    '            try { spartacusFull(c); } catch (Throwable ignored) {}\n'
    '        }\n'
    '        if (now - sp.getLong("r2544_255_real_wallet_ts", 0L) >= 20000L) {\n'
    '            try { realWallet(c); } catch (Throwable ignored) {}\n'
    '        }\n'
    '    }\n'
    '    public static byte[] chartPng(Context c, String symbol, String tf, String mode, boolean spartacusSource) throws Exception {\n'
    '        String sym = symbol == null ? "" : symbol.trim().toUpperCase(java.util.Locale.US);\n'
    '        if (!sym.isEmpty() && !sym.endsWith("USDT")) sym = sym + "USDT";\n'
    '        if (!sym.matches("[A-Z0-9]{2,28}USDT")) throw new Exception("Sembol geçersiz: " + sym);\n'
    '        String stf = tf == null ? "15m" : tf.trim().toLowerCase(java.util.Locale.US);\n'
    '        if (!stf.matches("1m|3m|5m|15m|30m|1h|4h|1d")) stf = "15m";\n'
    '        String smode = "sade".equalsIgnoreCase(mode) ? "sade" : ("clean".equalsIgnoreCase(mode) ? "clean" : "annotated");\n'
    '        check(c);\n'
    '        String bearer = token(c);\n'
    '        if (bearer.isEmpty()) throw new Exception("BrainHub token gerekli");\n'
    '        String q = "/chart/png?symbol=" + sym + "&tf=" + stf + "&mode=" + smode + (spartacusSource ? "&source=spartacus" : "");\n'
    '        HttpURLConnection conn = (HttpURLConnection) new URL(FIXED_ENDPOINT + q).openConnection();\n'
    '        conn.setRequestMethod("GET"); conn.setConnectTimeout(5000); conn.setReadTimeout(20000);\n'
    '        conn.setRequestProperty("Authorization", "Bearer " + bearer);\n'
    '        conn.setRequestProperty("Accept", "image/png");\n'
    '        try {\n'
    '            int code = conn.getResponseCode();\n'
    '            if (code < 200 || code >= 300) throw new Exception("Grafik HTTP " + code);\n'
    '            try (InputStream in = conn.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {\n'
    '                byte[] buf = new byte[8192]; int n;\n'
    '                while ((n = in.read(buf)) != -1) {\n'
    '                    out.write(buf, 0, n);\n'
    '                    if (out.size() > 2621440) throw new Exception("Grafik boyutu çok büyük");\n'
    '                }\n'
    '                return out.toByteArray();\n'
    '            }\n'
    '        } finally { conn.disconnect(); }\n'
    '    }\n'
)

client = replace(
    client,
    '    public static void refreshAuxTelemetry(Context c) {\n',
    '    public static void refreshAuxTelemetry(Context c) {\n'
    '        try { refreshSpartacusRich(c); } catch (Throwable ignored) {} // ' + MARKER + '\n'
)

# ------------------------------------------------------------------ 2) MainActivity.java: immediate card refresh + commanderScan checkbox in Settings
main = replace(
    main,
    '            try { v95132InstallLanesCard(); } catch (Throwable ignored) {}\n',
    '            try { v95132InstallLanesCard(); } catch (Throwable ignored) {}\n'
    '            try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {} // ' + MARKER + '\n'
)

main = replace(
    main,
    '        final android.widget.CheckBox cbCm = new android.widget.CheckBox(this);\n'
    '        cbCm.setText("Ücretsiz Kurul (2. görüş + JEV cevapsız yedeği)");\n'
    '        cbCm.setChecked(cfg.optBoolean("committeeEnabled", true));\n'
    '        box.addView(text("Marj (USDT, 1-100000):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMargin);\n'
    '        box.addView(text("Kaldıraç (1-50x):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edLev);\n'
    '        box.addView(text("En çok eşzamanlı pozisyon (1-20):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMax);\n'
    '        box.addView(text("Maks spread kalkanı (bps, 2-25):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edSpread);\n'
    '        box.addView(cbLimit); box.addView(cbJev); box.addView(cbCm);\n'
    '        new AlertDialog.Builder(this).setTitle("⚔️ SPARTACUS Ayarları (PC)").setView(box)\n'
    '            .setPositiveButton("Kaydet", (d, w) -> {\n'
    '                try {\n'
    '                    org.json.JSONObject p = new org.json.JSONObject();\n'
    '                    p.put("marginQuote", Double.parseDouble(edMargin.getText().toString().trim()));\n'
    '                    p.put("leverage", Integer.parseInt(edLev.getText().toString().trim()));\n'
    '                    p.put("maxPositions", Integer.parseInt(edMax.getText().toString().trim()));\n'
    '                    p.put("maxSpreadBps", Integer.parseInt(edSpread.getText().toString().trim()));\n'
    '                    p.put("entryMode", cbLimit.isChecked() ? "SMART_LIMIT" : "MARKET");\n'
    '                    p.put("jevEnabled", cbJev.isChecked());\n'
    '                    p.put("committeeEnabled", cbCm.isChecked());',
    '        final android.widget.CheckBox cbCm = new android.widget.CheckBox(this);\n'
    '        cbCm.setText("Ücretsiz Kurul (2. görüş + JEV cevapsız yedeği)");\n'
    '        cbCm.setChecked(cfg.optBoolean("committeeEnabled", true));\n'
    '        final android.widget.CheckBox cbCmd = new android.widget.CheckBox(this);\n'
    '        cbCmd.setText("Komutan 15dk + Top-3 Arena Tarama (commanderScan)");\n'
    '        cbCmd.setChecked(cfg.optBoolean("commanderScan", true));\n'
    '        box.addView(text("Marj (USDT, 1-100000):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMargin);\n'
    '        box.addView(text("Kaldıraç (1-50x):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edLev);\n'
    '        box.addView(text("En çok eşzamanlı pozisyon (1-20):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMax);\n'
    '        box.addView(text("Maks spread kalkanı (bps, 2-25):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edSpread);\n'
    '        box.addView(cbLimit); box.addView(cbJev); box.addView(cbCm); box.addView(cbCmd);\n'
    '        android.widget.ScrollView cfgScroll = new android.widget.ScrollView(this);\n'
    '        cfgScroll.addView(box);\n'
    '        new AlertDialog.Builder(this).setTitle("⚔️ SPARTACUS Ayarları (PC)").setView(cfgScroll)\n'
    '            .setPositiveButton("Kaydet", (d, w) -> {\n'
    '                try {\n'
    '                    org.json.JSONObject p = new org.json.JSONObject();\n'
    '                    p.put("marginQuote", Double.parseDouble(edMargin.getText().toString().trim()));\n'
    '                    p.put("leverage", Integer.parseInt(edLev.getText().toString().trim()));\n'
    '                    p.put("maxPositions", Integer.parseInt(edMax.getText().toString().trim()));\n'
    '                    p.put("maxSpreadBps", Integer.parseInt(edSpread.getText().toString().trim()));\n'
    '                    p.put("entryMode", cbLimit.isChecked() ? "SMART_LIMIT" : "MARKET");\n'
    '                    p.put("jevEnabled", cbJev.isChecked());\n'
    '                    p.put("committeeEnabled", cbCm.isChecked());\n'
    '                    p.put("commanderScan", cbCmd.isChecked());'
)

# ------------------------------------------------------------------ 3) Replace v95153InstallSpartacusCard with 5-Gear Visual Theater + 6-Tab Command Deck
bounds = method_bounds(main, '    private void v95153InstallSpartacusCard() {')
if not bounds:
    raise RuntimeError(f'{MARKER} v95153InstallSpartacusCard method bounds not found')

new_theater = r'''    // ============================================================
    // V95155_R2544_255_SPARTACUS_THEATER:
    // Animasyonlu 5 Dişli Görsel Strateji Tiyatrosu, Acemi-Dostu Canlı Türkçe Anlatım,
    // Açık Xx Kaldıraç Kokpiti, 5 Duraklı Kâr Koruma Rayı, Canlı PNG Grafik Gösterici
    // ve 6 Sekmeli "Her Şeye Erişim" Komuta Merkezi (Telefon Emir Atmaz — PC-Only).
    // ============================================================
    private android.animation.ValueAnimator v95155CardAnim;
    private android.graphics.drawable.GradientDrawable v95155CardBg;
    private boolean v95155CardHot = false;
    private float v95155GearDeg = 0f;
    private android.view.View v95155GearCanvasRef = null;

    private static final String[] V95155_TAB_LABELS = {
        "⚡ ÖZET & TOP-3",
        "🎯 RADAR & GRAFİK",
        "🛡 KALKAN & EV",
        "🤖 AJAN & KURUL",
        "📊 KARNE & BEYİN",
        "📜 İŞLEM & OTOPSİ"
    };

    private static String v95155SkipTr(String code) {
        if (code == null || code.isEmpty() || "null".equals(code)) return "beklemede";
        switch (code) {
            case "STOP_OUT_OF_LIMITS": return "Stop çok geniş (geçildi)";
            case "TOP3_AJAN_BEKLENIYOR": return "Top-3 anlık tetik bekliyor";
            case "MIKRO_TUZAK_RISKI": return "Mikro tuzak kalkanı";
            case "BALINA_AKISINA_KARSI": return "Balina / 5m+15m akış kilidi";
            case "MM_DAGITIM_TUZAGI": return "Dağıtım tuzağı engeli";
            case "ZIRVE_YORULMA_TUZAGI": return "24s zirve yorulma / tavan engeli";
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
    }

    private static String v95155Px(double v) {
        if (Double.isNaN(v) || v <= 0) return "—";
        if (v >= 100) return String.format(java.util.Locale.US, "%.2f", v);
        if (v >= 1) return String.format(java.util.Locale.US, "%.4f", v);
        if (v >= 0.01) return String.format(java.util.Locale.US, "%.5f", v);
        return String.format(java.util.Locale.US, "%.6f", v);
    }

    private static String v95155R(double v) {
        if (Double.isNaN(v)) return "—";
        return String.format(java.util.Locale.US, "%+.2fR", v);
    }

    private static String v95155Usd(double v) {
        if (Double.isNaN(v)) return "—";
        return String.format(java.util.Locale.US, "%+.2f $", v);
    }

    private static org.json.JSONObject v95155ReadSpartacusState(android.content.SharedPreferences sp) {
        org.json.JSONObject full = V95113PcTruth.json(sp.getString("r2544_255_spartacus_full", "{}"));
        if (full.length() > 0 && full.has("config")) {
            org.json.JSONObject norm = new org.json.JSONObject();
            try {
                java.util.Iterator<String> it = full.keys();
                while (it.hasNext()) { String k = it.next(); norm.put(k, full.get(k)); }
                norm.put("cfg", full.optJSONObject("config"));
                norm.put("active", full.optBoolean("activeNow", false));
                norm.put("isFull", true);
            } catch (Throwable ignored) {}
            return norm;
        }
        org.json.JSONObject compact = V95113PcTruth.json(sp.getString("r2544_218_spartacus", "{}"));
        try { compact.put("isFull", false); } catch (Throwable ignored) {}
        return compact;
    }

    private void v95155EnsureTheaterAnim(final boolean hot) {
        if (v95155CardAnim != null && v95155CardHot == hot && v95155CardAnim.isRunning()) return;
        if (v95155CardAnim != null) { v95155CardAnim.cancel(); v95155CardAnim = null; }
        v95155CardHot = hot;
        final int c1 = hot ? android.graphics.Color.rgb(217, 119, 6) : android.graphics.Color.rgb(30, 64, 175);
        final int c2 = hot ? android.graphics.Color.rgb(250, 204, 21) : android.graphics.Color.rgb(56, 189, 248);
        final android.animation.ArgbEvaluator eval = new android.animation.ArgbEvaluator();
        v95155CardAnim = android.animation.ValueAnimator.ofFloat(0f, 1f);
        v95155CardAnim.setDuration(2600L);
        v95155CardAnim.setRepeatCount(android.animation.ValueAnimator.INFINITE);
        v95155CardAnim.setInterpolator(new android.view.animation.LinearInterpolator());
        v95155CardAnim.addUpdateListener(an -> {
            float f = (Float) an.getAnimatedValue();
            float pulse = f <= 0.5f ? (f * 2f) : ((1f - f) * 2f);
            if (v95155CardBg != null) {
                v95155CardBg.setStroke(dp(2), (Integer) eval.evaluate(pulse, c1, c2));
            }
            v95155GearDeg = (v95155GearDeg + (hot ? 2.4f : 1.1f)) % 360f;
            if (v95155GearCanvasRef != null && v95155GearCanvasRef.isAttachedToWindow()) {
                v95155GearCanvasRef.invalidate();
            }
        });
        v95155CardAnim.start();
    }

    private android.view.View v95155BuildGearCanvas(final String[] titles, final String[] subs, final int[] colors, final org.json.JSONObject st) {
        android.view.View v = new android.view.View(this) {
            final android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            @Override
            protected void onDraw(android.graphics.Canvas canvas) {
                super.onDraw(canvas);
                int w = getWidth(), h = getHeight();
                if (w <= 0 || h <= 0) return;
                float cy = h * 0.41f;
                float step = w / 5f;
                float radius = Math.min(step * 0.30f, h * 0.24f);
                // Connecting glowing shaft beams between gears 1 -> 5
                for (int i = 0; i < 4; i++) {
                    float x1 = step * (i + 0.5f) + radius * 0.7f;
                    float x2 = step * (i + 1.5f) - radius * 0.7f;
                    p.setStyle(android.graphics.Paint.Style.STROKE);
                    p.setStrokeWidth(dp(2));
                    p.setColor(android.graphics.Color.argb(120, 148, 163, 184));
                    canvas.drawLine(x1, cy, x2, cy, p);
                }
                for (int i = 0; i < 5; i++) {
                    float cx = step * (i + 0.5f);
                    float r = (i == 3) ? radius * 1.10f : radius;
                    int col = colors[i];
                    float rot = (i % 2 == 0) ? v95155GearDeg : -v95155GearDeg;
                    canvas.save();
                    canvas.rotate(rot, cx, cy);
                    p.setStyle(android.graphics.Paint.Style.FILL);
                    p.setColor(android.graphics.Color.rgb(15, 23, 42));
                    canvas.drawCircle(cx, cy, r * 0.86f, p);
                    p.setStyle(android.graphics.Paint.Style.STROKE);
                    p.setStrokeWidth(dp(2));
                    p.setColor(col);
                    canvas.drawCircle(cx, cy, r * 0.86f, p);
                    int teeth = 8;
                    p.setStrokeWidth(dp(3));
                    for (int t = 0; t < teeth; t++) {
                        double a = (Math.PI * 2.0 * t) / teeth;
                        float sx = cx + (float) Math.cos(a) * (r * 0.84f);
                        float sy = cy + (float) Math.sin(a) * (r * 0.84f);
                        float ex = cx + (float) Math.cos(a) * (r * 1.14f);
                        float ey = cy + (float) Math.sin(a) * (r * 1.14f);
                        canvas.drawLine(sx, sy, ex, ey, p);
                    }
                    p.setStrokeWidth(dp(1));
                    p.setColor(android.graphics.Color.argb(140, 255, 255, 255));
                    canvas.drawCircle(cx, cy, r * 0.42f, p);
                    canvas.restore();
                    // Gear number inside hub
                    p.setStyle(android.graphics.Paint.Style.FILL);
                    p.setTextAlign(android.graphics.Paint.Align.CENTER);
                    p.setColor(android.graphics.Color.WHITE);
                    p.setTextSize(dp(11));
                    p.setFakeBoldText(true);
                    canvas.drawText(String.valueOf(i + 1), cx, cy + dp(4), p);
                    // Title + status sub below gear
                    p.setTextSize(dp(9));
                    p.setColor(col);
                    canvas.drawText(titles[i], cx, h - dp(19), p);
                    p.setFakeBoldText(false);
                    p.setTextSize(dp(8));
                    p.setColor(android.graphics.Color.rgb(203, 213, 225));
                    canvas.drawText(subs[i], cx, h - dp(7), p);
                }
            }
        };
        v.setLayoutParams(new android.widget.LinearLayout.LayoutParams(-1, dp(116)));
        android.graphics.drawable.GradientDrawable gbg = new android.graphics.drawable.GradientDrawable();
        gbg.setCornerRadius(dp(12));
        gbg.setColor(android.graphics.Color.rgb(10, 14, 26));
        gbg.setStroke(dp(1), android.graphics.Color.rgb(30, 41, 59));
        v.setBackground(gbg);
        v.setOnClickListener(view -> v95155GuideDialog(st));
        v95155GearCanvasRef = v;
        return v;
    }

    private void v95155ManualRefresh(final android.content.SharedPreferences sp) {
        Toast.makeText(this, "🔄 PC'den SPARTACUS & cüzdan verisi çekiliyor...", Toast.LENGTH_SHORT).show();
        v95132Io.execute(() -> {
            String tmpMsg;
            try {
                BrainHubClient.spartacusFull(this);
                try { BrainHubClient.realWallet(this); } catch (Throwable ignored) {}
                BrainHubClient.liveStatus(this);
                tmpMsg = "✓ PC canlı verisi yenilendi.";
            } catch (Throwable e) {
                tmpMsg = "Yenileme hatası: " + V95113PcTruth.err(e);
            }
            final String toastMsg = tmpMsg;
            runOnUiThread(() -> {
                Toast.makeText(this, toastMsg, Toast.LENGTH_SHORT).show();
                try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
            });
        });
    }

    private void v95155GuideDialog(org.json.JSONObject st) {
        org.json.JSONObject cfg = st == null ? null : st.optJSONObject("cfg");
        double m = cfg == null ? 15 : cfg.optDouble("marginQuote", 15);
        int lev = cfg == null ? 10 : cfg.optInt("leverage", 10);
        String guide = "SPARTACUS hiçbir teknik bilgi gerektirmeden paranızı nasıl korur ve büyütür?\n\n"
            + "1️⃣ PİYASA RADARI (Top-3 + Adaylar)\n"
            + "Her saniye Binance !ticker@arr akışından günün en hızlı hareket eden Top-3 coinini ve sıkışmadan erken fırlayan adayları seçer. Tekrar eden eski veya hacimsiz dinozor coinleri eler.\n\n"
            + "2️⃣ YAPI & GRAFİK (1m / 5m / 15m)\n"
            + "Top-3 coinlerde %100 canlı başarı veren 1 dakikalık (1M_VURKAC_SWING) ve 5 dakikalık (5M_SWING_3BAR) net stoplar kurulur; boş plan çıkarsa JEV'e gidilmeden 0 ms'de atlanır.\n\n"
            + "3️⃣ KALKAN & AKIŞ (Tuzak & Balina Kilidi)\n"
            + "5m ve 15m ikisi birden yükselirken ters SHORT atılmaz; L2 tahtada TRAP_RISK_ELEVATED/HIGH varsa sahte fitil tuzağına girilmez.\n\n"
            + "4️⃣ JEV KOMUTANI & KALDIRAÇ (" + lev + "x Standart / Coin Maks Top-3)\n"
            + "JEV + Kurul + EV >= +0.05R kapısından geçen emirde tek stop (1R) riski marjın en fazla %21–%25'iyle sınırlanır; her işlemin kaç X kaldıraçla açıldığı açık pozisyon rozetinde yazar (ör. " + String.format(java.util.Locale.US, "%.0f $ × %dx", m, lev) + ").\n\n"
            + "5️⃣ 5 DURAKLI KÂR KORUMA RAYI\n"
            + "Koruma → Yarı Koruma (+0.55R) → Başabaş (+0.75R) → +%32 Kâr Kilidi (+1.05R) → İz Süren Dalga (+1.50R / +22% ROI üstü %45-%76 kilit). Feyk silkelemelere aldanmaz, gerçek kârı teslim etmez.";
        new AlertDialog.Builder(this).setTitle("📖 SPARTACUS 5 Dişli Rehberi").setMessage(guide)
            .setPositiveButton("Anladım", null).show();
    }

    private void v95155ChartPickerDialog(org.json.JSONObject st) {
        java.util.LinkedHashSet<String> syms = new java.util.LinkedHashSet<>();
        org.json.JSONArray open = st.optJSONArray("open");
        if (open != null) for (int i = 0; i < open.length(); i++) {
            String s = open.optJSONObject(i) == null ? "" : open.optJSONObject(i).optString("sym", "");
            if (!s.isEmpty()) syms.add(s.toUpperCase(java.util.Locale.US));
        }
        org.json.JSONArray uni = st.optJSONArray("universe");
        if (uni != null) for (int i = 0; i < Math.min(12, uni.length()); i++) {
            String s = uni.optJSONObject(i) == null ? "" : uni.optJSONObject(i).optString("sym", "");
            if (!s.isEmpty()) syms.add(s.endsWith("USDT") ? s : (s + "USDT"));
        }
        if (syms.isEmpty()) { syms.add("BTCUSDT"); syms.add("ETHUSDT"); syms.add("SOLUSDT"); }
        final String[] arr = syms.toArray(new String[0]);
        new AlertDialog.Builder(this).setTitle("📊 Canlı Grafik Aç (Sembol Seç)")
            .setItems(arr, (d, which) -> v95155OpenChartDialog(arr[which], "15m"))
            .setNegativeButton("Kapat", null).show();
    }

    private void v95155OpenChartDialog(final String rawSym, final String initTf) {
        final String sym = rawSym.toUpperCase(java.util.Locale.US).endsWith("USDT") ? rawSym.toUpperCase(java.util.Locale.US) : (rawSym.toUpperCase(java.util.Locale.US) + "USDT");
        final String[] curTf = { initTf == null ? "15m" : initTf };
        final String[] curMode = { "annotated" };

        android.widget.LinearLayout wrap = new android.widget.LinearLayout(this);
        wrap.setOrientation(android.widget.LinearLayout.VERTICAL);
        wrap.setPadding(dp(12), dp(10), dp(12), dp(10));
        wrap.setBackgroundColor(android.graphics.Color.rgb(10, 14, 26));

        final android.widget.TextView info = text("⏳ " + sym + " (" + curTf[0] + ") grafiği PC'den yükleniyor...", 12f, android.graphics.Color.rgb(159, 227, 255), true);
        wrap.addView(info);

        android.widget.LinearLayout tfRow = new android.widget.LinearLayout(this);
        tfRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        android.widget.LinearLayout.LayoutParams tp = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tp.setMargins(0, 0, dp(3), 0);

        final android.widget.ImageView img = new android.widget.ImageView(this);
        img.setAdjustViewBounds(true);
        img.setScaleType(android.widget.ImageView.ScaleType.FIT_CENTER);
        android.widget.LinearLayout.LayoutParams ip = new android.widget.LinearLayout.LayoutParams(-1, dp(245));
        ip.setMargins(0, dp(8), 0, dp(8));

        final Runnable loadChart = () -> {
            info.setText("⏳ " + sym + " • " + curTf[0] + " (" + ("annotated".equals(curMode[0]) ? "SMC + Emirler" : "Sade") + ") yükleniyor...");
            v95132Io.execute(() -> {
                try {
                    byte[] bytes = BrainHubClient.chartPng(this, sym, curTf[0], curMode[0], true);
                    final android.graphics.Bitmap bmp = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    runOnUiThread(() -> {
                        if (bmp != null) {
                            img.setImageBitmap(bmp);
                            info.setText("✓ " + sym + " • " + curTf[0] + " CANLI GRAFİK (" + bmp.getWidth() + "x" + bmp.getHeight() + ")");
                        } else {
                            info.setText("Grafik çözümlenemedi.");
                        }
                    });
                } catch (Throwable e) {
                    runOnUiThread(() -> info.setText("⚠ Grafik hatası: " + V95113PcTruth.err(e)));
                }
            });
        };

        for (final String tfOpt : new String[]{"1m", "5m", "15m", "1h", "4h"}) {
            Button tb = button(tfOpt, android.graphics.Color.rgb(30, 41, 59));
            tb.setOnClickListener(v -> { curTf[0] = tfOpt; loadChart.run(); });
            tfRow.addView(tb, tp);
        }
        android.widget.LinearLayout.LayoutParams rowLp = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.setMargins(0, dp(6), 0, 0);
        wrap.addView(tfRow, rowLp);
        wrap.addView(img, ip);

        android.widget.LinearLayout chartBtns = new android.widget.LinearLayout(this);
        chartBtns.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        final Button bMode = button("Görünüm: SMC Detaylı (Sade?)", android.graphics.Color.rgb(51, 65, 85));
        bMode.setOnClickListener(v -> {
            curMode[0] = "annotated".equals(curMode[0]) ? "sade" : "annotated";
            bMode.setText("annotated".equals(curMode[0]) ? "Görünüm: SMC Detaylı (Sade?)" : "Görünüm: Sade (SMC?)");
            loadChart.run();
        });
        Button bImgRef = button("🔄 Grafiği Yenile", android.graphics.Color.rgb(15, 118, 110));
        bImgRef.setOnClickListener(v -> loadChart.run());
        android.widget.LinearLayout.LayoutParams cbp1 = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 2f);
        cbp1.setMargins(0, 0, dp(4), 0);
        android.widget.LinearLayout.LayoutParams cbp2 = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        chartBtns.addView(bMode, cbp1); chartBtns.addView(bImgRef, cbp2);
        wrap.addView(chartBtns);

        new AlertDialog.Builder(this).setTitle("📈 " + sym + " Canlı Grafik").setView(wrap)
            .setNegativeButton("Kapat", null).show();
        loadChart.run();
    }

    private static String v95155StatLine(String tag, org.json.JSONObject s) {
        if (s == null) return tag + ": veri yok";
        int n = s.optInt("n", 0);
        if (n == 0) return tag + ": 0 işlem • net +0.00 $";
        boolean hasW = (s.has("w") && !s.isNull("w")) || (s.has("winPct") && !s.isNull("winPct"));
        double wVal = s.has("w") && !s.isNull("w") ? s.optDouble("w", 0) : s.optDouble("winPct", 0);
        String w = hasW ? ("%" + Math.round(wVal)) : "—";
        double net = s.has("net") ? s.optDouble("net", 0) : s.optDouble("netUsd", 0);
        double rVal = s.has("R") ? s.optDouble("R", 0) : s.optDouble("sumR", 0);
        double exB = s.has("exBest") ? s.optDouble("exBest", 0) : s.optDouble("exBestUsd", 0);
        boolean hasSlip = (s.has("slip") && !s.isNull("slip")) || (s.has("avgSlipBps") && !s.isNull("avgSlipBps"));
        double slipVal = s.has("slip") && !s.isNull("slip") ? s.optDouble("slip", 0) : s.optDouble("avgSlipBps", 0);
        String slip = hasSlip ? String.format(java.util.Locale.US, " • kayma %.1f bps", slipVal) : "";
        return tag + ": " + n + " işlem • kazanan " + w
            + " • net " + v95155Usd(net)
            + " (" + v95155R(rVal) + ")"
            + " • en iyi hariç " + v95155Usd(exB) + slip;
    }

    private android.widget.TextView v95155Pill(String label, int bgCol, int txtCol) {
        android.widget.TextView tv = text(label, 10.5f, txtCol, true);
        tv.setPadding(dp(8), dp(3), dp(8), dp(3));
        android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
        bg.setCornerRadius(dp(8));
        bg.setColor(bgCol);
        tv.setBackground(bg);
        return tv;
    }

    private void v95153InstallSpartacusCard() {
        android.widget.LinearLayout root = v9544MainRoot();
        if (root == null) return;
        final android.content.SharedPreferences sp = getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE);
        final org.json.JSONObject st = v95155ReadSpartacusState(sp);
        android.widget.LinearLayout card = null;
        for (int i = 0; i < root.getChildCount(); i++) {
            android.view.View v = root.getChildAt(i);
            if ("v95153_spartacus_card".equals(String.valueOf(v.getTag())) && v instanceof android.widget.LinearLayout) {
                card = (android.widget.LinearLayout) v; break;
            }
        }
        if (st.length() == 0 || !st.has("cfg")) { if (card != null) card.setVisibility(android.view.View.GONE); return; }
        if (card == null) {
            card = new android.widget.LinearLayout(this);
            card.setTag("v95153_spartacus_card");
            card.setOrientation(android.widget.LinearLayout.VERTICAL);
            card.setPadding(dp(12), dp(12), dp(12), dp(12));
            v95155CardBg = new android.graphics.drawable.GradientDrawable();
            v95155CardBg.setCornerRadius(dp(16));
            v95155CardBg.setColor(android.graphics.Color.rgb(12, 16, 30));
            v95155CardBg.setStroke(dp(2), android.graphics.Color.rgb(245, 185, 66));
            card.setBackground(v95155CardBg);
            android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, dp(4), 0, dp(10));
            root.addView(card, 0, lp);
        } else if (v95155CardBg == null && card.getBackground() instanceof android.graphics.drawable.GradientDrawable) {
            v95155CardBg = (android.graphics.drawable.GradientDrawable) card.getBackground();
        }
        card.setVisibility(android.view.View.VISIBLE);
        card.removeAllViews();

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

        android.widget.LinearLayout.LayoutParams gap = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.setMargins(0, dp(8), 0, 0);

        // 1) HEADER + BINANCE WALLET SNAPSHOT
        String badge = (liveOn && "LIVE".equals(mode) && armed) ? "CANLI AKTİF"
            : (testOn && "TEST".equals(mode) && armed) ? "TEST AKTİF"
            : (liveOn ? "CANLI HAZIR (arm bekliyor)" : testOn ? "TEST HAZIR" : "DURDURULDU");
        card.addView(text("⚔️ SPARTACUS GÖRSEL TİYATRO  •  " + badge, 15f, android.graphics.Color.rgb(255, 226, 153), true));

        double margin = cfg.optDouble("marginQuote", 15);
        int lev = cfg.optInt("leverage", 10);
        org.json.JSONObject rw = V95113PcTruth.json(sp.getString("r2544_255_real_wallet", "{}"));
        org.json.JSONObject ac = V95113PcTruth.json(sp.getString("r2544_78_account", "{}"));
        String walStr = "";
        if (rw.optBoolean("ok", false)) {
            walStr = String.format(java.util.Locale.US, "💳 Binance Cüzdan: %.2f $ (Serbest %.2f $)", rw.optDouble("walletBalance", 0), rw.optDouble("availableBalance", 0));
        } else if (ac.optBoolean("ok", false)) {
            walStr = String.format(java.util.Locale.US, "💼 Hesap (" + mode + "): %.2f $ (Serbest %.2f $)", ac.optDouble("walletBalance", 0), ac.optDouble("availableBalance", 0));
        }
        String subLine = String.format(java.util.Locale.US, "%.0f $ × %dx = %.0f $ işlem gücü • En çok %d slot • %s • %s",
            margin, lev, margin * lev, cfg.optInt("maxPositions", 2), cfg.optString("entryMode", "SMART_LIMIT"), st.optString("version", "R2544.255"));
        if (!walStr.isEmpty()) card.addView(text(walStr, 12.5f, android.graphics.Color.rgb(134, 239, 172), true));
        card.addView(text(subLine, 11f, android.graphics.Color.rgb(148, 163, 184), false));

        // 2) LIVE 5-GEAR VISUAL THEATER CANVAS + PLAIN-TURKISH NARRATOR BANNER
        int emerald = android.graphics.Color.rgb(52, 211, 153);
        int gold = android.graphics.Color.rgb(250, 204, 21);
        int sky = android.graphics.Color.rgb(56, 189, 248);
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
        card.addView(v95155BuildGearCanvas(gTitles, gSubs, gCols, st), gap);

        // Narrator banner: plain-Turkish explanation of what the engine is doing right now
        StringBuilder narr = new StringBuilder("🎬 SİSTEM ŞU AN NE YAPIYOR?\n");
        if (openCount > 0 && open != null) {
            org.json.JSONObject l0 = open.optJSONObject(0);
            if (l0 != null) {
                narr.append(l0.optString("sym", "").replace("USDT", "")).append(" ")
                    .append(l0.optString("side", "")).append(" (").append(l0.optInt("leverage", lev)).append("x")
                    .append(l0.optBoolean("top3Arena", false) ? " Top-3 Arena" : "").append(") pozisyonu yönetiliyor: ")
                    .append(v95155R(l0.optDouble("pnlR", 0))).append(" • koruma fazı ")
                    .append(l0.optString("stopPhase", "KORUMA")).append(".");
            }
        } else if (!activeNow) {
            narr.append("Motor şu an duraklatılmış. 'CANLI' veya 'TEST' tuşuna bastığınızda 5 dişli otomatik olarak Top-3 (1sn akış) ve Standart 15dk radarını başlatır.");
        } else {
            org.json.JSONObject lv = jevLive == null ? null : jevLive.optJSONObject("lastVerdict");
            if (lv != null && !lv.optString("sym", "").isEmpty()) {
                narr.append("Son tarama: ").append(lv.optString("sym", "")).append(" → ")
                    .append(lv.optString("decision", "BEKLİYOR"))
                    .append(lv.optString("reason", "").isEmpty() ? "" : " (" + v95155SkipTr(lv.optString("reason", "")) + ")")
                    .append(". Yalnız 5 dişlinin tamamını geçen temiz fırsatlara giriş yapılır.");
            } else {
                narr.append("5 dişli canlı taramada: Top-3 + Adaylar 1m/5m/15m grafik + tuzak kalkanı ile taranıyor (rehber için yukarıdaki dişlilere dokunun).");
            }
        }
        android.widget.TextView tvNarr = text(narr.toString(), 11.5f, android.graphics.Color.rgb(224, 242, 254), false);
        tvNarr.setPadding(dp(10), dp(7), dp(10), dp(7));
        android.graphics.drawable.GradientDrawable nbg = new android.graphics.drawable.GradientDrawable();
        nbg.setCornerRadius(dp(10)); nbg.setColor(android.graphics.Color.rgb(17, 29, 46));
        nbg.setStroke(dp(1), android.graphics.Color.rgb(56, 189, 248));
        tvNarr.setBackground(nbg);
        card.addView(tvNarr, gap);

        // 3) QUICK CONTROLS STRIP (PC-ONLY SAFE)
        android.widget.LinearLayout.LayoutParams bw = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bw.setMargins(0, 0, dp(4), 0);

        android.widget.LinearLayout row1 = new android.widget.LinearLayout(this); row1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLive = button(liveOn ? "⏹ DURDUR (CANLI)" : "▶ CANLI BAŞLAT", liveOn ? android.graphics.Color.rgb(153, 27, 27) : android.graphics.Color.rgb(180, 83, 9));
        bLive.setOnClickListener(v -> v95153ToggleLive(sp, cfg, testSt));
        Button bTest = button("🧪 TEST: " + (testOn ? "AÇIK" : "KAPALI"), testOn ? android.graphics.Color.rgb(22, 101, 52) : android.graphics.Color.rgb(42, 48, 66));
        bTest.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("test", !testOn); v95153Send(sp, p, "SPARTACUS TEST: " + (!testOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bCmd = button("🎯 KOMUTAN: " + (cmdOn ? "ON" : "OFF"), cmdOn ? android.graphics.Color.rgb(30, 64, 175) : android.graphics.Color.rgb(42, 48, 66));
        bCmd.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("commanderScan", !cmdOn); v95153Send(sp, p, "Komutan Tarama: " + (!cmdOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        row1.addView(bLive, bw); row1.addView(bTest, bw); row1.addView(bCmd, bw);
        card.addView(row1, gap);

        android.widget.LinearLayout row2 = new android.widget.LinearLayout(this); row2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLong = button("▲ LONG: " + (longOn ? "ON" : "OFF"), longOn ? android.graphics.Color.rgb(21, 94, 72) : android.graphics.Color.rgb(42, 48, 66));
        bLong.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("longEnabled", !longOn); v95153Send(sp, p, "LONG: " + (!longOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bShort = button("▼ SHORT: " + (shortOn ? "ON" : "OFF"), shortOn ? android.graphics.Color.rgb(127, 29, 29) : android.graphics.Color.rgb(42, 48, 66));
        bShort.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("shortEnabled", !shortOn); v95153Send(sp, p, "SHORT: " + (!shortOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bCfg = button("⚙ AYARLAR", android.graphics.Color.rgb(55, 65, 92));
        bCfg.setOnClickListener(v -> v95153ConfigDialog(sp, cfg));
        Button bRef = button("🔄 YENİLE", android.graphics.Color.rgb(15, 118, 110));
        bRef.setOnClickListener(v -> v95155ManualRefresh(sp));
        row2.addView(bLong, bw); row2.addView(bShort, bw); row2.addView(bCfg, bw); row2.addView(bRef, bw);
        card.addView(row2, gap);

        android.widget.LinearLayout row3 = new android.widget.LinearLayout(this); row3.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bGuide = button("📖 REHBER", android.graphics.Color.rgb(49, 46, 129));
        bGuide.setOnClickListener(v -> v95155GuideDialog(st));
        Button bChart = button("📊 GRAFİK", android.graphics.Color.rgb(14, 116, 144));
        bChart.setOnClickListener(v -> v95155ChartPickerDialog(st));
        Button bApi = button("🔑 API→PC", android.graphics.Color.rgb(68, 64, 60));
        bApi.setOnClickListener(v -> v95143SendKeys());
        Button bSec = button("🧩 BÖLÜM", android.graphics.Color.rgb(40, 52, 70));
        bSec.setOnClickListener(v -> v95152SectionsDialog());
        row3.addView(bGuide, bw); row3.addView(bChart, bw); row3.addView(bApi, bw); row3.addView(bSec, bw);
        card.addView(row3, gap);

        // 4) OPEN POSITIONS COCKPIT WITH EXPLICIT Xx KALDIRAÇ BADGE, 5-STAGE RAIL & LIVE CHART BUTTON
        android.widget.LinearLayout openBox = new android.widget.LinearLayout(this);
        openBox.setOrientation(android.widget.LinearLayout.VERTICAL);
        openBox.setPadding(dp(10), dp(8), dp(10), dp(8));
        android.graphics.drawable.GradientDrawable obg = new android.graphics.drawable.GradientDrawable();
        obg.setCornerRadius(dp(12)); obg.setColor(android.graphics.Color.rgb(18, 25, 42));
        obg.setStroke(dp(1), openCount > 0 ? gold : android.graphics.Color.rgb(51, 65, 85));
        openBox.setBackground(obg);
        openBox.addView(text("📈 AÇIK SPARTACUS POZİSYONLARI (" + openCount + "/" + cfg.optInt("maxPositions", 2) + ")", 13f, android.graphics.Color.WHITE, true));
        if (openCount == 0) {
            openBox.addView(text("Şu an açık pozisyon yok — Top-3 (1 slot yedekli) ve 15dk Komutan 5 dişli taramada.", 11.5f, android.graphics.Color.rgb(148, 163, 184), false));
        } else if (open != null) {
            for (int i = 0; i < open.length(); i++) {
                final org.json.JSONObject l = open.optJSONObject(i); if (l == null) continue;
                final String lSym = l.optString("sym", "");
                String lSide = l.optString("side", "");
                int lLev = l.optInt("leverage", lev);
                double lMargin = l.optDouble("marginQuote", margin);
                double notional = lLev * lMargin;
                double pnlPct = l.optDouble("pnlPct", 0);
                double roiPct = pnlPct * lLev;
                double estUsd = notional * (pnlPct / 100.0);
                double pnlR = l.optDouble("pnlR", 0);
                double mfeR = l.optDouble("mfeR", 0);
                boolean isT3 = l.optBoolean("top3Arena", false);
                String phase = l.optString("stopPhase", "KORUMA");

                android.widget.LinearLayout rowHead = new android.widget.LinearLayout(this);
                rowHead.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                android.widget.LinearLayout.LayoutParams pr = new android.widget.LinearLayout.LayoutParams(-2, -2);
                pr.setMargins(0, dp(6), dp(6), 0);
                rowHead.addView(v95155Pill(("LONG".equals(lSide) ? "▲ " : "▼ ") + lSym.replace("USDT", "") + " " + lSide,
                    "LONG".equals(lSide) ? android.graphics.Color.rgb(22, 101, 52) : android.graphics.Color.rgb(153, 27, 27), android.graphics.Color.WHITE), pr);
                rowHead.addView(v95155Pill(lLev + "x KALDIRAÇ", android.graphics.Color.rgb(180, 83, 9), android.graphics.Color.rgb(254, 240, 138)), pr);
                rowHead.addView(v95155Pill(isT3 ? "⚡ TOP-3 ARENA" : "🧭 STANDART", android.graphics.Color.rgb(30, 58, 138), android.graphics.Color.rgb(191, 219, 254)), pr);
                openBox.addView(rowHead);

                int pCol = pnlR >= 0 ? android.graphics.Color.rgb(74, 222, 128) : android.graphics.Color.rgb(248, 113, 113);
                openBox.addView(text(String.format(java.util.Locale.US, "%+.2f $  (%+.1f%% ROI)  •  %s  •  Tepe %s",
                    estUsd, roiPct, v95155R(pnlR), v95155R(mfeR)), 14.5f, pCol, true));
                openBox.addView(text(String.format(java.util.Locale.US, "Büyüklük: %.0f USDT (Marj %.0f $ × %dx) • Stop Tipi: %s",
                    notional, lMargin, lLev, l.optString("stopBasis", l.optString("setup", "—"))), 11f, android.graphics.Color.rgb(203, 213, 225), false));

                double ePx = l.optDouble("entry", Double.NaN), mk = l.optDouble("curPx", Double.NaN), stPx = l.optDouble("stop", Double.NaN), tpPx = l.optDouble("target", Double.NaN);
                String liqStr = "";
                org.json.JSONObject liqObj = l.optJSONObject("liquidation");
                if (liqObj != null && liqObj.optBoolean("current", false) && liqObj.optDouble("liquidationPrice", 0) > 0) {
                    liqStr = " • Liq " + v95155Px(liqObj.optDouble("liquidationPrice", 0));
                }
                openBox.addView(text("Giriş " + v95155Px(ePx) + " → Anlık " + v95155Px(mk) + "\nStop " + v95155Px(stPx) + " (" + phase + ") • Hedef " + v95155Px(tpPx) + liqStr,
                    11.5f, android.graphics.Color.rgb(191, 219, 254), false));

                // 5-Stage Protection Rail
                int curStage = 0;
                if (phase.contains("YARI")) curStage = 1;
                else if (phase.contains("BASABAS")) curStage = 2;
                else if (phase.contains("KILIT") || phase.contains("RATCHET") || mfeR >= 1.05) curStage = 3;
                if (phase.contains("IZ") || phase.contains("TRAIL") || mfeR >= 1.50) curStage = 4;
                String[] stNames = {"1.KORUMA", "2.YARI", "3.BAŞABAŞ", "4.+%32 KİLİT", "5.İZ SÜREN"};
                StringBuilder rail = new StringBuilder();
                for (int k = 0; k < stNames.length; k++) {
                    if (k > 0) rail.append(" → ");
                    rail.append(k == curStage ? ("[" + stNames[k] + " ✓]") : stNames[k]);
                }
                openBox.addView(text(rail.toString(), 10f, gold, true));

                if (!Double.isNaN(stPx) && !Double.isNaN(tpPx) && !Double.isNaN(mk) && tpPx != stPx) {
                    android.widget.ProgressBar bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
                    bar.setMax(1000);
                    double frac = Math.max(0.0, Math.min(1.0, (mk - stPx) / (tpPx - stPx)));
                    bar.setProgress((int) Math.round(frac * 1000.0));
                    bar.setProgressTintList(android.content.res.ColorStateList.valueOf(pCol));
                    android.widget.LinearLayout.LayoutParams blp = new android.widget.LinearLayout.LayoutParams(-1, dp(8));
                    blp.setMargins(0, dp(4), 0, dp(4));
                    openBox.addView(bar, blp);
                }

                Button bPosChart = button("📊 " + lSym.replace("USDT", "") + " CANLI 15dk GRAFİĞİ AÇ", android.graphics.Color.rgb(14, 116, 144));
                bPosChart.setOnClickListener(v -> v95155OpenChartDialog(lSym, "15m"));
                openBox.addView(bPosChart, new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT));
            }
        }
        card.addView(openBox, gap);

        // 5) 6-TAB INTERACTIVE "HER ŞEYE ERİŞİM" COMMAND DECK
        final int activeTab = Math.max(0, Math.min(V95155_TAB_LABELS.length - 1, sp.getInt("v95155_tab", 0)));
        android.widget.HorizontalScrollView hsv = new android.widget.HorizontalScrollView(this);
        hsv.setHorizontalScrollBarEnabled(false);
        android.widget.LinearLayout tabRow = new android.widget.LinearLayout(this);
        tabRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        for (int ti = 0; ti < V95155_TAB_LABELS.length; ti++) {
            final int tabIdx = ti;
            Button tb = button(V95155_TAB_LABELS[ti], ti == activeTab ? android.graphics.Color.rgb(217, 119, 6) : android.graphics.Color.rgb(30, 41, 59));
            tb.setTextSize(10.5f);
            android.widget.LinearLayout.LayoutParams tlp = new android.widget.LinearLayout.LayoutParams(-2, -2);
            tlp.setMargins(0, 0, dp(5), 0);
            tb.setOnClickListener(v -> {
                sp.edit().putInt("v95155_tab", tabIdx).apply();
                try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
            });
            tabRow.addView(tb, tlp);
        }
        hsv.addView(tabRow);
        card.addView(hsv, gap);

        android.widget.LinearLayout panel = new android.widget.LinearLayout(this);
        panel.setOrientation(android.widget.LinearLayout.VERTICAL);
        panel.setPadding(dp(10), dp(8), dp(10), dp(8));
        android.graphics.drawable.GradientDrawable pbg = new android.graphics.drawable.GradientDrawable();
        pbg.setCornerRadius(dp(12)); pbg.setColor(android.graphics.Color.rgb(15, 22, 38));
        pbg.setStroke(dp(1), android.graphics.Color.rgb(51, 65, 85));
        panel.setBackground(pbg);

        if (activeTab == 0) {
            // TAB 0: ÖZET & TOP-3 ARENA + JEV KOMUTANI + 8 ÇARK
            if (top3Arena != null) {
                StringBuilder t3 = new StringBuilder("⚡ TOP-3 ARENA CANLI NÖBETÇİ");
                if (top3Arena.optBoolean("slotReservedForTop3", false)) t3.append(" • [1 SLOT VIP AYRILDI]");
                org.json.JSONArray at3 = top3Arena.optJSONArray("activeTop3");
                if (at3 != null && at3.length() > 0) {
                    for (int i = 0; i < at3.length(); i++) {
                        org.json.JSONObject x = at3.optJSONObject(i); if (x == null) continue;
                        t3.append("\n#").append(x.optInt("rank", i + 1)).append(" ").append(x.optString("sym", "").replace("USDT", ""))
                          .append(String.format(java.util.Locale.US, " %+.1f%%", x.optDouble("chg24", 0)))
                          .append(" • ").append(x.optBoolean("triggered", false) ? ("🔥 " + x.optString("agent", "") + " " + x.optString("side", "")) : x.optString("summaryTr", "izleniyor"));
                    }
                } else {
                    t3.append("\nCanlı 1sn !ticker@arr akışı bekleniyor.");
                }
                panel.addView(text(t3.toString(), 11.5f, gold, false));
            }
            org.json.JSONObject jSrc = jev != null ? jev : jevLive;
            if (jSrc != null) {
                int jCalls = jSrc.has("calls") ? jSrc.optInt("calls", 0) : 0;
                int jOk = jSrc.has("okC") ? jSrc.optInt("okC", 0) : jSrc.optInt("okCalls", 0);
                int jRej = jSrc.has("rej") ? jSrc.optInt("rej", 0) : jSrc.optInt("rejects", 0);
                String jQuote = jSrc.optString("quote", "Top 6 + Aday avı devrede.");
                StringBuilder jb = new StringBuilder("🛡 JEV KOMUTANI • " + (jSrc.optBoolean("ok", false) ? "KOMUTA AKTİF" : "YEDEKTE"));
                jb.append(" • karar ").append(jOk).append("/").append(jCalls).append(" • ret ").append(jRej);
                if (jSrc.has("rem") && !jSrc.isNull("rem")) jb.append(String.format(java.util.Locale.US, " • bütçe %.3f $", jSrc.optDouble("rem", 0)));
                else if (jSrc.has("remainingUsd") && !jSrc.isNull("remainingUsd")) jb.append(String.format(java.util.Locale.US, " • bütçe %.3f $", jSrc.optDouble("remainingUsd", 0)));
                org.json.JSONObject lv = jSrc.optJSONObject("lastVerdict");
                if (lv != null && !lv.optString("sym", "").isEmpty()) {
                    jb.append("\nSon hüküm: ").append(lv.optString("sym", "")).append(" → ").append(lv.optString("decision", ""))
                      .append(lv.has("p1R") && !lv.isNull("p1R") ? String.format(java.util.Locale.US, " • p1R %.2f • EV %+.2fR", lv.optDouble("p1R", 0), lv.optDouble("evR", 0)) : "");
                }
                jb.append("\n“").append(jQuote).append("”");
                panel.addView(text(jb.toString(), 11.5f, android.graphics.Color.rgb(255, 228, 181), false), gap);
            }
            org.json.JSONArray gears = st.optJSONArray("gears");
            if (gears != null && gears.length() > 0) {
                StringBuilder gb = new StringBuilder("⚙ 8 ÇARK CANLI DURUMU");
                for (int i = 0; i < gears.length(); i++) {
                    org.json.JSONObject g = gears.optJSONObject(i); if (g == null) continue;
                    gb.append("\n").append(g.optBoolean("ok", false) ? "✓ " : "• ").append(i + 1).append(". ").append(g.optString("ad", g.optString("id", ""))).append(": ").append(g.optString("ozet", "—"));
                }
                panel.addView(text(gb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), gap);
            }
        } else if (activeTab == 1) {
            // TAB 1: RADAR & GRAFİK (16 COİN + TEK DOKUNUŞLA GRAFİK AÇ)
            org.json.JSONObject lc = st.optJSONObject("lastChart");
            org.json.JSONObject hc = lc == null ? null : lc.optJSONObject("humanChart");
            org.json.JSONObject ch = st.optJSONObject("chart");
            if (lc != null && hc != null) {
                final String cSym = lc.optString("sym", "—");
                String cLine = "📈 İNSAN GÖZÜ GRAFİK OKUMA: " + cSym
                    + (lc.optString("setup", "").isEmpty() ? "" : " • " + lc.optString("side", "") + " " + lc.optString("setup", ""))
                    + "\nOB: " + (hc.optJSONArray("orderBlocks") == null ? 0 : hc.optJSONArray("orderBlocks").length())
                    + " • FVG: " + (hc.optJSONArray("fvg") == null ? 0 : hc.optJSONArray("fvg").length())
                    + " • Formasyon: " + (hc.optJSONArray("formations") == null ? 0 : hc.optJSONArray("formations").length());
                panel.addView(text(cLine, 11.5f, android.graphics.Color.rgb(159, 227, 255), false));
                Button bc = button("📊 " + cSym + " GRAFİĞİ AÇ (1m/5m/15m/1h/4h)", android.graphics.Color.rgb(14, 116, 144));
                bc.setOnClickListener(v -> v95155OpenChartDialog(cSym, "15m"));
                panel.addView(bc, gap);
            } else if (ch != null) {
                final String cSym = ch.optString("sym", "BTC");
                panel.addView(text("📈 İNSAN GÖZÜ GRAFİK OKUMA: " + cSym + " • OB " + ch.optInt("ob", 0) + " • FVG " + ch.optInt("fvg", 0) + " • BOS " + ch.optString("bos", "—"), 11.5f, android.graphics.Color.rgb(159, 227, 255), false));
            }
            org.json.JSONArray uni = st.optJSONArray("universe");
            panel.addView(text("🎯 TOP 6 YÜKSELEN + TOP 1-2-3 ADAY RADARI (" + (uni == null ? 0 : uni.length()) + " coin • dokun = grafik)", 12f, gold, true), gap);
            if (uni != null && uni.length() > 0) {
                for (int i = 0; i < Math.min(16, uni.length()); i++) {
                    org.json.JSONObject u = uni.optJSONObject(i); if (u == null) continue;
                    final String uSym = u.optString("sym", "");
                    String tier = u.optString("tier", "");
                    String tag = "TOP6".equals(tier) ? "TOP6" : ("ADAY".equals(tier) ? "ADAY" : "VOL");
                    String why = !u.optString("setup", "").isEmpty() && !"null".equals(u.optString("setup", ""))
                        ? (u.optString("side", "") + " " + u.optString("setup", ""))
                        : v95155SkipTr(u.optString("skipReason", ""));
                    Button rowBtn = button(String.format(java.util.Locale.US, "[%s #%d] %s %+.1f%% • %s  📊",
                        tag, u.optInt("rank", i + 1), uSym.replace("USDT", ""), u.optDouble("chg24", 0), why),
                        android.graphics.Color.rgb(24, 34, 54));
                    rowBtn.setTextSize(10.5f);
                    rowBtn.setOnClickListener(v -> v95155OpenChartDialog(uSym, "15m"));
                    panel.addView(rowBtn, new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT));
                }
            }
        } else if (activeTab == 2) {
            // TAB 2: KALKAN & EV + TELEMETRİ
            StringBuilder eb = new StringBuilder("🛡 EV KAPISI & TÜM GÜVENLİK KALKANLARI");
            if (evCal != null) {
                eb.append(String.format(java.util.Locale.US, "\nEV Kapısı: WIN %.2fR • minEV %+.2fR • minGüven %.2f",
                    evCal.optDouble("winR", 1.25), evCal.optDouble("minEvR", 0.05), evCal.optDouble("minConfidence", 0.04)));
                org.json.JSONObject sh = evCal.optJSONObject("shadowCalibration");
                if (sh != null) eb.append("\nEmpirical Bayes: ").append(sh.optInt("resolvedSamples", 0)).append(" çözülen örnek");
                org.json.JSONObject rg = evCal.optJSONObject("earlyExitRegret");
                if (rg != null) eb.append(" • Erken Çıkış Pişmanlığı: ").append(rg.optInt("regretCount", 0)).append(" işlem");
            }
            if (tel != null) {
                eb.append("\n\n⚙ CANLI MOTOR SAYAÇLARI")
                  .append("\nTarama: ").append(tel.optInt("scans", 0)).append(" • Kurulum: ").append(tel.optInt("setupsFound", 0))
                  .append(" • Top-3 Tetik: ").append(tel.optInt("top3Triggers", 0)).append(" • Top-3 Giriş: ").append(tel.optInt("top3Entries", 0))
                  .append("\nFeyk Kalkanı: ").append(tel.optInt("fakeMoveShields", 0))
                  .append(" • Mark-Lag Kalkanı: ").append(tel.optInt("markLagShields", 0))
                  .append(" • Kurumsal/Tuzak Ret: ").append(tel.optInt("institutionalBlocks", 0))
                  .append(top3Arena != null ? (" • Top-3 Kuru-Dönüş Koruması: " + top3Arena.optInt("dryPlanSkips", 0)) : "")
                  .append("\nStop Taşıma: ").append(tel.optInt("stopMoves", 0))
                  .append(" • Kısmi Kâr: ").append(tel.optInt("partialTps", 0))
                  .append(" • Maker/Taker: ").append(tel.optInt("makerFills", 0)).append("/").append(tel.optInt("marketFills", 0));
                org.json.JSONObject blk = tel.optJSONObject("blocked");
                if (blk != null && blk.length() > 0) {
                    eb.append("\n\n⛔ ENGEL SAYILARI");
                    java.util.Iterator<String> ks = blk.keys();
                    while (ks.hasNext()) {
                        String k = ks.next();
                        int cnt = blk.optInt(k, 0);
                        if (cnt > 0) eb.append("\n• ").append(v95155SkipTr(k)).append(": ").append(cnt);
                    }
                }
            } else {
                eb.append("\nTam telemetri için 🔄 YENİLE butonuna basın.");
            }
            panel.addView(text(eb.toString(), 11.5f, android.graphics.Color.rgb(191, 219, 254), false));
        } else if (activeTab == 3) {
            // TAB 3: AJANLAR & ÜCRETSİZ MODEL MASASI
            org.json.JSONArray ags = st.optJSONArray("agents");
            if (ags != null && ags.length() > 0) {
                StringBuilder ab = new StringBuilder("🤖 AJANLAR & OFİS ÇALIŞANLARI (" + ags.length() + ")");
                for (int i = 0; i < ags.length(); i++) {
                    org.json.JSONObject ag = ags.optJSONObject(i); if (ag == null) continue;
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
                    for (int i = 0; i < Math.min(16, ms.length()); i++) {
                        org.json.JSONObject m = ms.optJSONObject(i); if (m == null) continue;
                        if (i > 0) cb.append(" • ");
                        boolean okM = m.has("healthy") ? m.optBoolean("healthy", false) : m.optBoolean("ok", false);
                        cb.append(okM ? "✓" : "×").append(m.optString("id", ""));
                    }
                }
                org.json.JSONObject lv = cm.optJSONObject("lastVote") != null ? cm.optJSONObject("lastVote") : cm.optJSONObject("last");
                if (lv != null) cb.append("\nSon oy: ").append(lv.optString("sym", "")).append(" → ").append(lv.optString("majority", lv.optString("maj", "—")))
                    .append(" (").append(lv.optInt("approve", lv.optInt("app", 0))).append("/").append(lv.optInt("voters", lv.optInt("n", 0))).append(")");
                panel.addView(text(cb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), gap);
            }
        } else if (activeTab == 4) {
            // TAB 4: DÜRÜSTLÜK KARNELERİ + ALT STRATEJİ MATRİSLERİ + BEYİN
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
                        String key = mk.next();
                        org.json.JSONObject row = mo.optJSONObject(key);
                        if (row != null && row.optInt("n", 0) > 0) sb.append("\n").append(v95155StatLine(key, row));
                    }
                }
            }
            org.json.JSONObject kb = st.optJSONObject("knowledge") != null ? st.optJSONObject("knowledge") : st.optJSONObject("kb");
            if (kb != null) sb.append("\n\n📚 Temiz GitHub bilgi: ").append(kb.optInt("usable", 0)).append(" aktif kural (").append(kb.optInt("filteredStubs", kb.optInt("filtered", 0))).append(" boş elendi)");
            panel.addView(text(sb.toString(), 11f, android.graphics.Color.rgb(253, 224, 71), false));
        } else {
            // TAB 5: SON İŞLEMLER, KARARLAR VE BEYİN OTOPSİLERİ
            org.json.JSONArray rec = st.optJSONArray("recentTrades");
            if (rec != null && rec.length() > 0) {
                StringBuilder rb = new StringBuilder("💼 SON KAPANAN İŞLEMLER");
                for (int i = 0; i < Math.min(8, rec.length()); i++) {
                    org.json.JSONObject t = rec.optJSONObject(i); if (t == null) continue;
                    rb.append("\n• ").append(t.optString("sym", "").replace("USDT", "")).append(" ")
                      .append(t.optString("side", "")).append(" ")
                      .append(t.optInt("leverage", 0) > 0 ? (t.optInt("leverage", 0) + "x ") : "")
                      .append("[").append(t.optString("why", "")).append("] → ")
                      .append(v95155Usd(t.optDouble("netUsd", 0))).append(" (").append(v95155R(t.optDouble("rMultiple", 0))).append(")");
                }
                panel.addView(text(rb.toString(), 11f, android.graphics.Color.WHITE, false));
            }
            org.json.JSONArray decs = st.optJSONArray("recentDecisions") != null ? st.optJSONArray("recentDecisions") : st.optJSONArray("decisions");
            if (decs != null && decs.length() > 0) {
                StringBuilder db = new StringBuilder("🧭 SON KARARLAR");
                for (int i = 0; i < Math.min(6, decs.length()); i++) {
                    org.json.JSONObject d = decs.optJSONObject(i); if (d == null) continue;
                    db.append("\n• ").append(d.optString("sym", "")).append(" ").append(d.optString("side", ""))
                      .append(" → ").append(d.optString("action", d.optString("act", "")))
                      .append(" (").append(v95155SkipTr(d.optString("reason", d.optString("why", "")))).append(")");
                }
                panel.addView(text(db.toString(), 11f, android.graphics.Color.rgb(191, 219, 254), false), gap);
            }
            org.json.JSONArray autos = st.optJSONArray("recentAutopsies") != null ? st.optJSONArray("recentAutopsies") : st.optJSONArray("autopsies");
            if (autos != null && autos.length() > 0) {
                StringBuilder ab = new StringBuilder("🧠 SON BEYİN OTOPSİLERİ");
                for (int i = 0; i < Math.min(6, autos.length()); i++) {
                    org.json.JSONObject a = autos.optJSONObject(i); if (a == null) continue;
                    String txt = a.optString("autopsyTr", a.optString("txt", ""));
                    ab.append("\n• ").append(txt);
                }
                panel.addView(text(ab.toString(), 11f, android.graphics.Color.rgb(216, 180, 254), false), gap);
            }
        }
        card.addView(panel, gap);

        String err = st.optString("lastError", st.optString("err", ""));
        if (!err.isEmpty() && !"null".equals(err)) {
            card.addView(text("⚠ " + err, 11f, android.graphics.Color.rgb(248, 113, 113), false), gap);
        }
    }'''

main = main[:bounds[0]] + new_theater + main[bounds[1]:]

# Append V95155 marker clearly at end of MainActivity.java & BrainHubClient.java
if '// ' + MARKER not in main:
    main = main.rstrip('\n') + '\n// ' + MARKER + '\n'
if '// ' + MARKER not in client:
    client = client.rstrip('\n') + '\n// ' + MARKER + '\n'

MAIN.write_text(main, encoding='utf-8')
CLIENT.write_text(client, encoding='utf-8')

build = re.sub(r'versionCode\s+(\d+)', lambda x: 'versionCode ' + str(int(x.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.149-r2544.256-spartacus-theater'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print(MARKER + '_SOURCE_OK')
