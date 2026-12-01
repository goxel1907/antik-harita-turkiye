"""R2544.218 APK 9.5.146: SPARTACUS STRATEJİSİ big master card at the VERY TOP of the phone app.
- Displays 8-gear live health, open SPARTACUS positions (LONG + SHORT), TEST & LIVE honesty scorecards,
  side/setup brain matrix, clean GitHub rule count, recent decisions and Turkish autopsies.
- Controls send PC-only settings via POST /live/spartacus (motor, TEST, CANLI with explicit GERÇEK PARA
  confirmation, LONG/SHORT, JEV, Kurul, margin, leverage 10-25x, maxPositions, maxSpreadBps, entryMode).
- Phone NEVER places orders directly (PC-only, fail-closed; never touches /live/execute).
"""
from pathlib import Path
import re

APP = Path('/tmp/futures15m-build/Futures15mAlarm')
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
CLIENT = J / 'BrainHubClient.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95153_R2544_218_SPARTACUS'


def replace(s, old, new):
    if s.count(old) != 1:
        raise RuntimeError('V95153 source anchor mismatch (%d): %s' % (s.count(old), old[:100]))
    return s.replace(old, new, 1)


main = MAIN.read_text(encoding='utf-8')
client = CLIENT.read_text(encoding='utf-8')
build = BUILD.read_text(encoding='utf-8')
if 'V95152_R2544_185_BOLUMLER' not in main:
    raise RuntimeError('V95153 requires V95152')
if MARKER in main:
    raise RuntimeError('V95153 already applied')

# 1) BrainHubClient: store compact `spartacus` status from /live/status?compact=1 + POST /live/spartacus settings
client = replace(
    client,
    '            .putString("r2544_148_kesif",status.optJSONObject("kesif")==null?"{}":status.optJSONObject("kesif").toString()) // V95149_R2544_148_KESIF\n',
    '            .putString("r2544_148_kesif",status.optJSONObject("kesif")==null?"{}":status.optJSONObject("kesif").toString()) // V95149_R2544_148_KESIF\n'
    '            .putString("r2544_218_spartacus",status.optJSONObject("spartacus")==null?"{}":status.optJSONObject("spartacus").toString()) // V95153_R2544_218_SPARTACUS\n'
)

client = replace(
    client,
    '    public static JSONObject selectLanesBody(Context c, JSONObject body, boolean liveConfirm) throws Exception {\n',
    '    // V95153_R2544_218_SPARTACUS: PC-only SPARTACUS settings (never an exchange order; PC validates and executes).\n'
    '    public static JSONObject setSpartacus(Context c, JSONObject body) throws Exception {\n'
    '        check(c);\n'
    '        body.put("source", "APK");\n'
    '        return post(c, "/live/spartacus", body, true);\n'
    '    }\n'
    '    public static JSONObject selectLanesBody(Context c, JSONObject body, boolean liveConfirm) throws Exception {\n'
)

# 2) MainActivity: hook SPARTACUS card right BEFORE position card (at index 0 — VERY TOP) + register in Bölümler
main = replace(
    main,
    '        try { v95146InstallPositionCard(); } catch (Throwable ignored) {} // V95146_R2544_147_POZ_KART\n',
    '        try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {} // V95153_R2544_218_SPARTACUS\n'
    '        try { v95146InstallPositionCard(); } catch (Throwable ignored) {} // V95146_R2544_147_POZ_KART\n'
)

main = replace(
    main,
    '        {"v95146_pos_card", "Açık pozisyon", "1"},\n',
    '        {"v95153_spartacus_card", "⚔️ SPARTACUS Stratejisi (Ana Beyin)", "1"},\n'
    '        {"v95146_pos_card", "Açık pozisyon", "1"},\n'
)

methods = r'''    // ============================================================
    // V95153_R2544_218_SPARTACUS: En üst tek ana strateji & birleşik beyin kartı.
    // Telefon emir göndermez (PC-only); kontroller yalnız PC /live/spartacus ayarını günceller.
    // ============================================================
    private static String v95153Usd(double v) {
        if (Double.isNaN(v)) return "—";
        return String.format(java.util.Locale.US, "%+.2f $", v);
    }
    private static String v95153R(double v) {
        if (Double.isNaN(v)) return "—";
        return String.format(java.util.Locale.US, "%+.2fR", v);
    }
    private static String v95153StatLine(String tag, org.json.JSONObject s) {
        if (s == null) return tag + ": veri yok";
        int n = s.optInt("n", 0);
        if (n == 0) return tag + ": 0 işlem • net +0.00 $";
        String w = s.has("w") && !s.isNull("w") ? ("%" + s.optInt("w", 0)) : "—";
        String slip = s.has("slip") && !s.isNull("slip") ? String.format(java.util.Locale.US, " • kayma %.1f bps", s.optDouble("slip", 0)) : "";
        return tag + ": " + n + " işlem • kazanan " + w
            + " • net " + v95153Usd(s.optDouble("net", 0))
            + " (" + v95153R(s.optDouble("R", 0)) + ")"
            + " • en iyi hariç " + v95153Usd(s.optDouble("exBest", 0)) + slip;
    }
    private void v95153Send(final android.content.SharedPreferences sp, final org.json.JSONObject patch, final String okMsg) {
        v95132Io.execute(() -> {
            String msg;
            try {
                org.json.JSONObject out = BrainHubClient.setSpartacus(this, patch);
                boolean ok = out != null && out.optBoolean("ok", false);
                msg = ok ? okMsg : ("SPARTACUS ayarı yapılmadı: " + (out == null ? "PC cevapsız" : out.optString("error", "hata")));
            } catch (Throwable e) {
                msg = "SPARTACUS ayarı gönderilemedi: " + V95113PcTruth.err(e);
            }
            v95132Done(sp, msg);
        });
    }
    private void v95153ToggleLive(final android.content.SharedPreferences sp, final org.json.JSONObject cfg, final org.json.JSONObject testSt) {
        final boolean cur = cfg.optBoolean("live", false);
        final double m = cfg.optDouble("marginQuote", 15);
        final int lev = cfg.optInt("leverage", 10);
        final int maxPos = cfg.optInt("maxPositions", 2);
        if (cur) {
            try {
                org.json.JSONObject p = new org.json.JSONObject(); p.put("live", false);
                v95153Send(sp, p, "SPARTACUS CANLI kapatıldı.");
            } catch (Throwable ignored) {}
            return;
        }
        int tn = testSt == null ? 0 : testSt.optInt("n", 0);
        double tnet = testSt == null ? 0 : testSt.optDouble("net", 0);
        String msg = "SPARTACUS CANLI anahtarını AÇMAK üzeresin (GERÇEK PARA — Binance Futures).\n\n"
            + "Dürüstlük uyarısı: İleriye dönük kârlılık henüz kanıtlı DEĞİLDİR (TEST kaydı: " + tn + " işlem, " + v95153Usd(tnet) + ").\n\n"
            + "İşlem ayarı: " + String.format(java.util.Locale.US, "%.0f", m) + " $ × " + lev + "x = " + String.format(java.util.Locale.US, "%.0f", m * lev) + " $ pozisyon • en çok " + maxPos + " lot • giriş: " + cfg.optString("entryMode", "SMART_LIMIT") + ".\n"
            + "Telefon emir atmaz; yalnız PC'deki SPARTACUS CANLI anahtarını açar. Çalışma izni (CANLI'ya geç) yine sende.";
        new AlertDialog.Builder(this).setTitle("SPARTACUS CANLI (GERÇEK PARA)").setMessage(msg)
            .setPositiveButton("AÇ - GERÇEK PARA", (d, w) -> {
                try {
                    org.json.JSONObject p = new org.json.JSONObject(); p.put("live", true);
                    v95153Send(sp, p, "PC onayı: SPARTACUS CANLI anahtarı AÇIK.");
                } catch (Throwable ignored) {}
            })
            .setNegativeButton("Vazgeç", null).show();
    }
    private void v95153ConfigDialog(final android.content.SharedPreferences sp, final org.json.JSONObject cfg) {
        android.widget.LinearLayout box = new android.widget.LinearLayout(this);
        box.setOrientation(android.widget.LinearLayout.VERTICAL);
        box.setPadding(dp(16), dp(10), dp(16), dp(4));
        final android.widget.EditText edMargin = new android.widget.EditText(this);
        edMargin.setInputType(android.text.InputType.TYPE_CLASS_NUMBER | android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL);
        edMargin.setText(String.valueOf(cfg.optDouble("marginQuote", 15)));
        final android.widget.EditText edLev = new android.widget.EditText(this);
        edLev.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        edLev.setText(String.valueOf(cfg.optInt("leverage", 10)));
        final android.widget.EditText edMax = new android.widget.EditText(this);
        edMax.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        edMax.setText(String.valueOf(cfg.optInt("maxPositions", 2)));
        final android.widget.EditText edSpread = new android.widget.EditText(this);
        edSpread.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        edSpread.setText(String.valueOf(cfg.optInt("maxSpreadBps", 8)));
        final android.widget.CheckBox cbLimit = new android.widget.CheckBox(this);
        cbLimit.setText("Akıllı Limit (SMART_LIMIT • düşük kayma / maker)");
        cbLimit.setChecked("SMART_LIMIT".equals(cfg.optString("entryMode", "SMART_LIMIT")));
        final android.widget.CheckBox cbJev = new android.widget.CheckBox(this);
        cbJev.setText("JEV Ana Beyin (son karar + açık pozisyon yönetimi)");
        cbJev.setChecked(cfg.optBoolean("jevEnabled", true));
        final android.widget.CheckBox cbCm = new android.widget.CheckBox(this);
        cbCm.setText("Ücretsiz Kurul (2. görüş + JEV cevapsız yedeği)");
        cbCm.setChecked(cfg.optBoolean("committeeEnabled", true));
        box.addView(text("Marj (USDT, 5-10000):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMargin);
        box.addView(text("Kaldıraç (10-25x):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edLev);
        box.addView(text("En çok eşzamanlı lot (1-5):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMax);
        box.addView(text("Maks spread kalkanı (bps, 2-25):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edSpread);
        box.addView(cbLimit); box.addView(cbJev); box.addView(cbCm);
        new AlertDialog.Builder(this).setTitle("⚔️ SPARTACUS Ayarları (PC)").setView(box)
            .setPositiveButton("Kaydet", (d, w) -> {
                try {
                    org.json.JSONObject p = new org.json.JSONObject();
                    p.put("marginQuote", Double.parseDouble(edMargin.getText().toString().trim()));
                    p.put("leverage", Integer.parseInt(edLev.getText().toString().trim()));
                    p.put("maxPositions", Integer.parseInt(edMax.getText().toString().trim()));
                    p.put("maxSpreadBps", Integer.parseInt(edSpread.getText().toString().trim()));
                    p.put("entryMode", cbLimit.isChecked() ? "SMART_LIMIT" : "MARKET");
                    p.put("jevEnabled", cbJev.isChecked());
                    p.put("committeeEnabled", cbCm.isChecked());
                    v95153Send(sp, p, "SPARTACUS ayarları PC'ye kaydedildi.");
                } catch (Throwable e) {
                    Toast.makeText(this, "Geçersiz sayı: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            })
            .setNegativeButton("Vazgeç", null).show();
    }
    private void v95153InstallSpartacusCard() {
        android.widget.LinearLayout root = v9544MainRoot();
        if (root == null) return;
        android.content.SharedPreferences sp = getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE);
        org.json.JSONObject st = V95113PcTruth.json(sp.getString("r2544_218_spartacus", "{}"));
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
            card.setPadding(dp(14), dp(12), dp(14), dp(12));
            android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
            bg.setCornerRadius(dp(16));
            bg.setColor(android.graphics.Color.rgb(16, 18, 34));
            bg.setStroke(dp(2), android.graphics.Color.rgb(245, 185, 66));
            card.setBackground(bg);
            android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, dp(4), 0, dp(10));
            root.addView(card, 0, lp);
        }
        card.setVisibility(android.view.View.VISIBLE);
        card.removeAllViews();
        final org.json.JSONObject cfg = st.optJSONObject("cfg") == null ? new org.json.JSONObject() : st.optJSONObject("cfg");
        final org.json.JSONObject stats = st.optJSONObject("stats");
        final org.json.JSONObject testSt = stats == null ? null : stats.optJSONObject("test");
        final org.json.JSONObject liveSt = stats == null ? null : stats.optJSONObject("live");
        String mode = st.optString("mode", "?");
        boolean armed = st.optBoolean("armed", false);
        boolean liveOn = cfg.optBoolean("live", false), testOn = cfg.optBoolean("test", false);
        boolean longOn = cfg.optBoolean("longEnabled", true), shortOn = cfg.optBoolean("shortEnabled", true);
        String badge = (liveOn && "LIVE".equals(mode) && armed) ? "CANLI AKTİF"
            : (testOn && "TEST".equals(mode) && armed) ? "TEST AKTİF"
            : (liveOn ? "CANLI HAZIR (arm bekliyor)" : testOn ? "TEST HAZIR" : "HAZIR (kapalı)");
        card.addView(text("⚔️ SPARTACUS STRATEJİSİ  •  " + badge, 15f, android.graphics.Color.rgb(255, 226, 153), true));
        double margin = cfg.optDouble("marginQuote", 15);
        int lev = cfg.optInt("leverage", 10);
        card.addView(text("Tek ana beyin • LONG + SHORT simetrik • " + String.format(java.util.Locale.US, "%.0f", margin) + " $ × " + lev + "x = " + String.format(java.util.Locale.US, "%.0f", margin * lev) + " $ • en çok " + cfg.optInt("maxPositions", 2) + " lot • " + cfg.optString("entryMode", "SMART_LIMIT") + " • kip: " + mode + (armed ? " (ÇALIŞIYOR)" : " (durduruldu)"),
            11.5f, android.graphics.Color.rgb(203, 213, 225), false));
        android.widget.LinearLayout.LayoutParams gap = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.setMargins(0, dp(8), 0, 0);

        // Kontrol satırı 1: TEST / CANLI / LONG / SHORT
        android.widget.LinearLayout row1 = new android.widget.LinearLayout(this);
        row1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        android.widget.LinearLayout.LayoutParams bw = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bw.setMargins(0, 0, dp(4), 0);
        Button bTest = button("TEST: " + (testOn ? "AÇIK" : "KAPALI"), testOn ? android.graphics.Color.rgb(22, 101, 52) : android.graphics.Color.rgb(42, 48, 66));
        bTest.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("test", !testOn); v95153Send(sp, p, "SPARTACUS TEST: " + (!testOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bLive = button("CANLI: " + (liveOn ? "AÇIK" : "KAPALI"), liveOn ? android.graphics.Color.rgb(153, 27, 27) : android.graphics.Color.rgb(58, 36, 42));
        bLive.setOnClickListener(v -> v95153ToggleLive(sp, cfg, testSt));
        row1.addView(bTest, bw); row1.addView(bLive, bw);
        card.addView(row1, gap);

        android.widget.LinearLayout row2 = new android.widget.LinearLayout(this);
        row2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLong = button("LONG: " + (longOn ? "AÇIK" : "KAPALI"), longOn ? android.graphics.Color.rgb(21, 94, 72) : android.graphics.Color.rgb(42, 48, 66));
        bLong.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("longEnabled", !longOn); v95153Send(sp, p, "SPARTACUS LONG: " + (!longOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bShort = button("SHORT: " + (shortOn ? "AÇIK" : "KAPALI"), shortOn ? android.graphics.Color.rgb(127, 29, 29) : android.graphics.Color.rgb(42, 48, 66));
        bShort.setOnClickListener(v -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("shortEnabled", !shortOn); v95153Send(sp, p, "SPARTACUS SHORT: " + (!shortOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        row2.addView(bLong, bw); row2.addView(bShort, bw);
        card.addView(row2, gap);

        Button bCfg = button("⚙ Marj / Kaldıraç / Akıllı Limit / JEV Ayarla", android.graphics.Color.rgb(55, 65, 92));
        bCfg.setOnClickListener(v -> v95153ConfigDialog(sp, cfg));
        card.addView(bCfg, gap);

        // 8 Çark Durumu
        org.json.JSONArray gears = st.optJSONArray("gears");
        if (gears != null && gears.length() > 0) {
            StringBuilder gb = new StringBuilder("⚙ 8 ÇARK CANLI DURUMU");
            for (int i = 0; i < gears.length(); i++) {
                org.json.JSONObject g = gears.optJSONObject(i); if (g == null) continue;
                gb.append("\n").append(g.optBoolean("ok", false) ? "✓ " : "• ").append(i + 1).append(". ").append(g.optString("ad", g.optString("id", ""))).append(": ").append(g.optString("ozet", "—"));
            }
            card.addView(text(gb.toString(), 11.5f, android.graphics.Color.rgb(167, 243, 208), false), gap);
        }

        // Açık pozisyonlar
        org.json.JSONArray open = st.optJSONArray("open");
        StringBuilder ob = new StringBuilder("📈 AÇIK SPARTACUS POZİSYONLARI (" + (open == null ? 0 : open.length()) + "/" + cfg.optInt("maxPositions", 2) + ")");
        if (open == null || open.length() == 0) ob.append("\nŞu an açık SPARTACUS pozisyonu yok — 8 çark taramada.");
        else for (int i = 0; i < open.length(); i++) {
            org.json.JSONObject l = open.optJSONObject(i); if (l == null) continue;
            ob.append("\n").append("LONG".equals(l.optString("side")) ? "▲ " : "▼ ")
              .append(l.optString("sym", "").replace("USDT", "")).append(" ").append(l.optString("side", ""))
              .append(" [").append(l.optString("mode", "")).append(" • ").append(l.optString("setup", "")).append("]")
              .append("\n   giriş ").append(l.optDouble("entry", 0)).append(" → ").append(l.optDouble("curPx", 0))
              .append(" • stop ").append(l.optDouble("stop", 0)).append(" (").append(l.optString("stopPhase", "KORUMA")).append(")")
              .append(" • ").append(v95153R(l.optDouble("pnlR", 0)))
              .append(" • tepe ").append(v95153R(l.optDouble("mfeR", 0)))
              .append(" • kayma ").append(String.format(java.util.Locale.US, "%.1f bps", l.optDouble("slippageBps", 0)));
        }
        card.addView(text(ob.toString(), 12f, android.graphics.Color.WHITE, false), gap);

        // Karneler + Beyin Matrisi
        StringBuilder sb = new StringBuilder("📊 DÜRÜSTLÜK KARNELERİ\n");
        sb.append(v95153StatLine("TEST", testSt)).append("\n");
        sb.append(v95153StatLine("CANLI", liveSt));
        org.json.JSONObject bySide = st.optJSONObject("bySide");
        if (bySide != null) {
            sb.append("\n").append(v95153StatLine("LONG", bySide.optJSONObject("LONG")));
            sb.append("\n").append(v95153StatLine("SHORT", bySide.optJSONObject("SHORT")));
        }
        org.json.JSONObject kb = st.optJSONObject("kb");
        if (kb != null) sb.append("\nTemiz GitHub bilgi: ").append(kb.optInt("usable", 0)).append(" aktif kural (").append(kb.optInt("filtered", 0)).append(" boş taslak elendi)");
        card.addView(text(sb.toString(), 11.5f, android.graphics.Color.rgb(253, 224, 71), false), gap);

        // Son kararlar ve otopsiler
        org.json.JSONArray decs = st.optJSONArray("decisions");
        if (decs != null && decs.length() > 0) {
            StringBuilder db = new StringBuilder("🧭 SON KARARLAR");
            for (int i = 0; i < Math.min(4, decs.length()); i++) {
                org.json.JSONObject d = decs.optJSONObject(i); if (d == null) continue;
                db.append("\n• ").append(d.optString("sym", "")).append(" ").append(d.optString("side", "")).append(" → ").append(d.optString("act", "")).append(" (").append(d.optString("why", "")).append(")");
            }
            card.addView(text(db.toString(), 11f, android.graphics.Color.rgb(191, 219, 254), false), gap);
        }
        org.json.JSONArray autos = st.optJSONArray("autopsies");
        if (autos != null && autos.length() > 0) {
            StringBuilder ab = new StringBuilder("🧠 SON BEYİN OTOPSİLERİ");
            for (int i = 0; i < Math.min(4, autos.length()); i++) {
                org.json.JSONObject a = autos.optJSONObject(i); if (a == null) continue;
                ab.append("\n• ").append(a.optString("txt", ""));
            }
            card.addView(text(ab.toString(), 11f, android.graphics.Color.rgb(216, 180, 254), false), gap);
        }
        String err = st.optString("err", "");
        if (!err.isEmpty() && !"null".equals(err)) card.addView(text("⚠ " + err, 11f, android.graphics.Color.rgb(248, 113, 113), false), gap);
    }
'''

main = replace(main, '    private void v95146InstallPositionCard() {', methods + '\n    private void v95146InstallPositionCard() {')

MAIN.write_text(main, encoding='utf-8')
CLIENT.write_text(client, encoding='utf-8')

build = re.sub(r'versionCode\s+(\d+)', lambda x: 'versionCode ' + str(int(x.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.146-r2544.218-spartacus'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print('V95153_R2544_218_SPARTACUS_SOURCE_OK')
