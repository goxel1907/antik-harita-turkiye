"""R2544.264 APK 9.5.151: SPARTACUS Pro Clean Terminal UI & Legacy Clutter Purge.

Upgrades on top of V95156 (9.5.150):
- Purges/hides obsolete overlapping legacy overlays and pre-Spartacus UI clutter:
  - Sticky overlapping v9527TopDashboard ("PORTFOY / 24 SAAT")
  - Floating bottom overlays (legacy 9Router TradeAgent "AJAN", "ANALIZ PAKETI", "USTE")
  - Obsolete main root forms ("PLAN KODU", "GUNCEL HARICI ANALIZ PROMPTU", "HARICI ANALIZ PAKETI",
    "KAYITLI HARICI PLANLAR", "KAYITLI PLANLAR", "5.118-r2544-claude" header, "Bolumler" bar)
- Updates TradeAgentActivity away from the stuck "9Router kontrol ediliyor..." state.
- Redesigns SPARTACUS Visual Theater into a sleek, unclipped dark terminal layout:
  - Unpaired setup card shown cleanly whenever PC is not yet configured (never blank!)
  - Compact obsidian-slate masthead + tabular wallet card + update banner
  - Responsive 2-col / 3-col action grid (single-line ellipsized buttons, zero mid-word clipping!)
  - Unified API & PC Link menu + 03:00 daily-close/funding Turkish block labels
- Preserves R2539 PC-only / fail-closed strictly: NEVER calls /live/execute or /live/burst or port 8787.
"""
from pathlib import Path
import os
import re

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
CLIENT = J / 'BrainHubClient.java'
AGENT = J / 'TradeAgentActivity.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95157_R2544_264_SPARTACUS_PRO_CLEAN_UI'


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

if 'V95156_R2544_260_AUTO_UPDATE' not in main:
    raise RuntimeError(f'{MARKER} requires V95156')
if MARKER in main or MARKER in client:
    raise RuntimeError(f'{MARKER} already applied')
if 'ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY' not in client:
    raise RuntimeError(f'{MARKER} PC-only boundary missing')

# 1) BrainHubClient.java: bump LOCAL_APK_VERSION to 9.5.151
client = replace(
    client,
    '    public static final String LOCAL_APK_VERSION = "9.5.150";',
    '    public static final String LOCAL_APK_VERSION = "9.5.151";'
)

# 2) TradeAgentActivity.java (if present): replace stuck 9Router status with SPARTACUS return screen
if AGENT.exists():
    agent_src = AGENT.read_text(encoding='utf-8')
    if '9Router kontrol ediliyor…' in agent_src:
        agent_src = agent_src.replace(
            '        status = label("9Router kontrol ediliyor…", 11.5f, Color.rgb(148,163,184), false);',
            '        status = label("SPARTACUS PC motoru aktif • eski 9Router sohbeti kapatıldı", 11.5f, Color.rgb(134,239,172), false);'
        )
        if 'finish()' not in agent_src:
            agent_src = agent_src.replace(
                '        brain.setOnClickListener(v -> startActivity(new android.content.Intent(this, BrainActivity.class)));',
                '        brain.setText("← SPARTACUS Komuta Merkezine Dön");\n        brain.setOnClickListener(v -> finish());'
            )
        if MARKER not in agent_src:
            agent_src = agent_src.rstrip('\n') + '\n// ' + MARKER + '\n'
        AGENT.write_text(agent_src, encoding='utf-8')

# 3) MainActivity.java: update v95155SkipTr with R2544.264 03:00 rollover & funding shield translations
skip_bounds = method_bounds(main, '    private static String v95155SkipTr(String code) {')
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

# 4) Hook v95157PurgeLegacyClutter into onCreate & v9548RefreshDynamicCards
main = replace(
    main,
    '        try { v95152ApplySections(); } catch (Throwable ignored) {} // V95152_R2544_185_BOLUMLER\n',
    '        try { v95152ApplySections(); } catch (Throwable ignored) {} // V95152_R2544_185_BOLUMLER\n'
    '        try { v95157PurgeLegacyClutter(); } catch (Throwable ignored) {} // ' + MARKER + '\n'
)
main = replace(
    main,
    '        v9527InstallTopDashboard();\n        v9527RefreshTopText();\n',
    '        v9527InstallTopDashboard();\n        v9527RefreshTopText();\n        try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}\n        try { v95157PurgeLegacyClutter(); } catch (Throwable ignored) {} // ' + MARKER + '\n'
)

# 5) Replace v95153InstallSpartacusCard with SPARTACUS Pro Studio Terminal helpers + redesigned card
card_bounds = method_bounds(main, '    private void v95153InstallSpartacusCard() {')
if not card_bounds:
    raise RuntimeError(f'{MARKER} v95153InstallSpartacusCard bounds not found')

new_pro_ui = r'''    // ============================================================
    // V95157_R2544_264_SPARTACUS_PRO_CLEAN_UI:
    // Profesyonel, çakışmasız, kırpılmasız tek SPARTACUS Komuta Merkezi.
    // Eski portföy sticky banner'ı, 9Router floating AJAN butonu, PLAN KODU /
    // HARİCİ ANALİZ / KAYITLI PLANLAR ve gereksiz kartlar tamamen gizlenir.
    // Telefon emir atmaz (PC-only fail-closed).
    // ============================================================
    private void v95157PurgeLegacyClutter() {
        try {
            if (v9527TopDashboard != null && v9527TopDashboard.getVisibility() != android.view.View.GONE) {
                v9527TopDashboard.setVisibility(android.view.View.GONE);
            }
            android.view.View contentView = findViewById(android.R.id.content);
            if (contentView instanceof android.view.ViewGroup) {
                android.view.ViewGroup cg = (android.view.ViewGroup) contentView;
                for (int ci = 0; ci < cg.getChildCount(); ci++) {
                    android.view.View cv = cg.getChildAt(ci);
                    Object cTag = cv.getTag();
                    String tagStr = cTag == null ? "" : String.valueOf(cTag);
                    if (cv.getId() == 940401 || "v9568_trade_agent".equals(tagStr) || "v9545_top_overlay".equals(tagStr)) {
                        if (cv.getVisibility() != android.view.View.GONE) cv.setVisibility(android.view.View.GONE);
                    }
                }
            }
            android.widget.LinearLayout mainRoot = v9544MainRoot();
            if (mainRoot != null) {
                mainRoot.setBackgroundColor(android.graphics.Color.rgb(6, 9, 17));
                mainRoot.setPadding(dp(10), dp(10), dp(10), dp(24));
                for (int ri = 0; ri < mainRoot.getChildCount(); ri++) {
                    android.view.View rv = mainRoot.getChildAt(ri);
                    if (!"v95153_spartacus_card".equals(String.valueOf(rv.getTag()))) {
                        if (rv.getVisibility() != android.view.View.GONE) rv.setVisibility(android.view.View.GONE);
                    }
                }
            }
        } catch (Throwable ignored) {}
    }

    private Button v95157Btn(String label, int fillCol, int strokeCol, int txtCol, float spSize) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setTextColor(txtCol);
        btn.setTextSize(spSize);
        btn.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        btn.setAllCaps(false);
        btn.setGravity(Gravity.CENTER);
        btn.setMinWidth(0);
        btn.setMinimumWidth(0);
        btn.setMinHeight(0);
        btn.setMinimumHeight(0);
        btn.setSingleLine(true);
        btn.setEllipsize(android.text.TextUtils.TruncateAt.END);
        btn.setPadding(dp(8), dp(10), dp(8), dp(10));
        android.graphics.drawable.GradientDrawable gd = new android.graphics.drawable.GradientDrawable();
        gd.setCornerRadius(dp(10));
        gd.setColor(fillCol);
        gd.setStroke(dp(1), strokeCol);
        btn.setBackground(gd);
        return btn;
    }

    private android.widget.LinearLayout v95157PanelBox(int fillCol, int strokeCol, int radiusDp) {
        android.widget.LinearLayout box = new android.widget.LinearLayout(this);
        box.setOrientation(android.widget.LinearLayout.VERTICAL);
        box.setPadding(dp(11), dp(10), dp(11), dp(10));
        android.graphics.drawable.GradientDrawable gd = new android.graphics.drawable.GradientDrawable();
        gd.setCornerRadius(dp(radiusDp));
        gd.setColor(fillCol);
        gd.setStroke(dp(1), strokeCol);
        box.setBackground(gd);
        return box;
    }

    private void v95157OpenApiAndToolsDialog(final android.content.SharedPreferences spNow) {
        String[] menuItems = {
            "🔑 Binance API Anahtarını Telefona Gir / Düzenle",
            "📤 Kayıtlı API Anahtarını PC'ye Aktar (DPAPI)",
            "🔗 PC Sunucu Bağlantısı & Token (Auto / Arm)",
            "🔋 Arka Plan Pil Optimizasyonunu Kapat"
        };
        new AlertDialog.Builder(this)
            .setTitle("🔑 API & PC Bağlantı Araçları")
            .setItems(menuItems, (dlgRef, pickIdx) -> {
                if (pickIdx == 0) v9522ShowApiSettings();
                else if (pickIdx == 1) v95143SendKeys();
                else if (pickIdx == 2) v9576ShowAutoSettings();
                else if (pickIdx == 3) openBatterySettings();
            })
            .setNegativeButton("Kapat", null)
            .show();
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
            card.setPadding(dp(12), dp(12), dp(12), dp(12));
            v95155CardBg = new android.graphics.drawable.GradientDrawable();
            v95155CardBg.setCornerRadius(dp(16));
            v95155CardBg.setColor(android.graphics.Color.rgb(13, 19, 34));
            v95155CardBg.setStroke(dp(1), android.graphics.Color.rgb(30, 41, 59));
            card.setBackground(v95155CardBg);
            android.widget.LinearLayout.LayoutParams cardLp = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
            cardLp.setMargins(0, dp(2), 0, dp(8));
            root.addView(card, 0, cardLp);
        } else if (v95155CardBg == null && card.getBackground() instanceof android.graphics.drawable.GradientDrawable) {
            v95155CardBg = (android.graphics.drawable.GradientDrawable) card.getBackground();
        }
        card.setVisibility(android.view.View.VISIBLE);
        card.removeAllViews();

        android.widget.LinearLayout.LayoutParams gap = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.setMargins(0, dp(8), 0, 0);

        if (st.length() == 0 || !st.has("cfg")) {
            v95155EnsureTheaterAnim(false);
            card.addView(text("⚔ SPARTACUS TERMINAL  •  APK v" + BrainHubClient.LOCAL_APK_VERSION, 15f, android.graphics.Color.rgb(248, 250, 252), true));
            card.addView(text("PC bağlantısı bekleniyor. Telefon emir göndermez — tüm işlemler güvenli PC motorunda çalışır.", 12f, android.graphics.Color.rgb(148, 163, 184), false), gap);
            v95156InstallUpdateBanner(card, sp, st);
            android.widget.LinearLayout setupRow1 = new android.widget.LinearLayout(this);
            setupRow1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            android.widget.LinearLayout.LayoutParams sbp = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            sbp.setMargins(0, 0, dp(6), 0);
            android.widget.LinearLayout.LayoutParams sbpEnd = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            Button btnPair = v95157Btn("🔗 PC Bağlantısı", android.graphics.Color.rgb(29, 78, 216), android.graphics.Color.rgb(59, 130, 246), android.graphics.Color.WHITE, 12f);
            btnPair.setOnClickListener(tapPair -> v9576ShowAutoSettings());
            Button btnRetry = v95157Btn("🔄 Bağlan / Yenile", android.graphics.Color.rgb(15, 118, 110), android.graphics.Color.rgb(45, 212, 191), android.graphics.Color.WHITE, 12f);
            btnRetry.setOnClickListener(tapRetry -> v95155ManualRefresh(sp));
            setupRow1.addView(btnPair, sbp);
            setupRow1.addView(btnRetry, sbpEnd);
            card.addView(setupRow1, gap);

            android.widget.LinearLayout setupRow2 = new android.widget.LinearLayout(this);
            setupRow2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            Button btnApiSetup = v95157Btn("🔑 API & Araçlar", android.graphics.Color.rgb(30, 41, 59), android.graphics.Color.rgb(71, 85, 105), android.graphics.Color.WHITE, 12f);
            btnApiSetup.setOnClickListener(tapApiSetup -> v95157OpenApiAndToolsDialog(sp));
            Button btnUpdSetup = v95157Btn("⬆ Güncelleme", android.graphics.Color.rgb(30, 41, 59), android.graphics.Color.rgb(71, 85, 105), android.graphics.Color.WHITE, 12f);
            btnUpdSetup.setOnClickListener(tapUpdSetup -> v95156OpenUpdateDialog(sp, st));
            setupRow2.addView(btnApiSetup, sbp);
            setupRow2.addView(btnUpdSetup, sbpEnd);
            card.addView(setupRow2, gap);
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

        // 1) CLEAN MASTHEAD + WALLET HERO CARD
        android.widget.LinearLayout topBar = new android.widget.LinearLayout(this);
        topBar.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        android.widget.TextView brandTv = text("⚔ SPARTACUS", 16f, android.graphics.Color.rgb(248, 250, 252), true);
        topBar.addView(brandTv, new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        String badge = (liveOn && "LIVE".equals(mode) && armed) ? "● CANLI AKTİF"
            : (testOn && "TEST".equals(mode) && armed) ? "● TEST AKTİF"
            : (liveOn ? "● CANLI HAZIR" : testOn ? "● TEST HAZIR" : "● DURAKLATILDI");
        int badgeBg = (liveOn && armed) ? android.graphics.Color.rgb(6, 78, 59)
            : (testOn && armed) ? android.graphics.Color.rgb(30, 58, 138) : android.graphics.Color.rgb(51, 65, 85);
        int badgeTxt = (liveOn && armed) ? android.graphics.Color.rgb(110, 231, 183)
            : (testOn && armed) ? android.graphics.Color.rgb(147, 197, 253) : android.graphics.Color.rgb(203, 213, 225);
        topBar.addView(v95155Pill(badge, badgeBg, badgeTxt));
        card.addView(topBar);

        double margin = cfg.optDouble("marginQuote", 15);
        int lev = cfg.optInt("leverage", 10);
        org.json.JSONObject rw = V95113PcTruth.json(sp.getString("r2544_255_real_wallet", "{}"));
        org.json.JSONObject ac = V95113PcTruth.json(sp.getString("r2544_78_account", "{}"));

        android.widget.LinearLayout heroBox = v95157PanelBox(android.graphics.Color.rgb(17, 25, 45), android.graphics.Color.rgb(38, 53, 84), 12);
        String walMain = "Cüzdan bekleniyor";
        String walSub = V95113PcTruth.label(sp, System.currentTimeMillis());
        if (rw.optBoolean("ok", false)) {
            walMain = String.format(java.util.Locale.US, "💳 %.2f USDT  •  Serbest %.2f $", rw.optDouble("walletBalance", 0), rw.optDouble("availableBalance", 0));
        } else if (ac.optBoolean("ok", false)) {
            walMain = String.format(java.util.Locale.US, "💼 %.2f USDT (" + mode + ")  •  Serbest %.2f $", ac.optDouble("walletBalance", 0), ac.optDouble("availableBalance", 0));
        }
        android.widget.TextView tvWal = text(walMain, 14f, android.graphics.Color.rgb(110, 231, 183), true);
        tvWal.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        heroBox.addView(tvWal);
        String subLine = String.format(java.util.Locale.US, "%.0f $ × %dx = %.0f $ güç  •  %d slot  •  %s\n%s  •  APK v%s  •  %s",
            margin, lev, margin * lev, cfg.optInt("maxPositions", 2), cfg.optString("entryMode", "SMART_LIMIT"),
            st.optString("version", "R2544.264"), BrainHubClient.LOCAL_APK_VERSION, walSub);
        heroBox.addView(text(subLine, 10.5f, android.graphics.Color.rgb(148, 163, 184), false));
        v95156InstallUpdateBanner(heroBox, sp, st);
        card.addView(heroBox, gap);

        // 2) LIVE 5-GEAR VISUAL THEATER CANVAS + PLAIN-TURKISH NARRATOR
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

        StringBuilder narr = new StringBuilder("🎬 Canlı Durum: ");
        if (openCount > 0 && open != null) {
            org.json.JSONObject l0 = open.optJSONObject(0);
            if (l0 != null) {
                narr.append(l0.optString("sym", "").replace("USDT", "")).append(" ")
                    .append(l0.optString("side", "")).append(" (").append(l0.optInt("leverage", lev)).append("x")
                    .append(l0.optBoolean("top3Arena", false) ? " Top-3" : "").append(") ")
                    .append(v95155R(l0.optDouble("pnlR", 0))).append(" • ")
                    .append(l0.optString("stopPhase", "KORUMA"));
            }
        } else if (!activeNow) {
            narr.append("Motor duraklatılmış. Canlı Başlat veya Test tuşuyla 5 dişli radar devreye girer.");
        } else {
            org.json.JSONObject lv = jevLive == null ? null : jevLive.optJSONObject("lastVerdict");
            if (lv != null && !lv.optString("sym", "").isEmpty()) {
                String gateR = lv.optString("gateReason", "");
                String rTxt = !gateR.isEmpty() ? v95155SkipTr(gateR) : (lv.optString("reason", "").isEmpty() ? "" : v95155SkipTr(lv.optString("reason", "")));
                narr.append(lv.optString("sym", "")).append(" → ").append(lv.optString("decision", "BEKLİYOR"))
                    .append(rTxt.isEmpty() ? "" : " (" + rTxt + ")");
            } else {
                narr.append("5 dişli canlı tarama + 03:00 kapanış/fonlama kalkanı devrede (rehber için dişlilere dokunun).");
            }
        }
        android.widget.TextView tvNarr = text(narr.toString(), 11.5f, android.graphics.Color.rgb(224, 242, 254), false);
        tvNarr.setPadding(dp(10), dp(8), dp(10), dp(8));
        android.graphics.drawable.GradientDrawable nbg = new android.graphics.drawable.GradientDrawable();
        nbg.setCornerRadius(dp(10)); nbg.setColor(android.graphics.Color.rgb(15, 26, 46));
        nbg.setStroke(dp(1), android.graphics.Color.rgb(56, 189, 248));
        tvNarr.setBackground(nbg);
        card.addView(tvNarr, gap);

        // 3) UNCLIPPED 2-COL & 3-COL AVIONICS CONTROL GRID (ZERO TRUNCATION!)
        android.widget.LinearLayout.LayoutParams colSp = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        colSp.setMargins(0, 0, dp(5), 0);
        android.widget.LinearLayout.LayoutParams colEnd = new android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f);

        android.widget.LinearLayout ctlRow1 = new android.widget.LinearLayout(this);
        ctlRow1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLive = v95157Btn(
            liveOn ? "⏹ Canlıyı Durdur" : "▶ Canlı Başlat",
            liveOn ? android.graphics.Color.rgb(127, 29, 29) : android.graphics.Color.rgb(6, 95, 70),
            liveOn ? android.graphics.Color.rgb(248, 113, 113) : android.graphics.Color.rgb(52, 211, 153),
            android.graphics.Color.WHITE, 12f
        );
        bLive.setOnClickListener(tapLive -> v95153ToggleLive(sp, cfg, testSt));
        Button bLink = v95157Btn("🔗 PC Bağlantı & Arm", android.graphics.Color.rgb(30, 58, 138), android.graphics.Color.rgb(96, 165, 250), android.graphics.Color.WHITE, 12f);
        bLink.setOnClickListener(tapLink -> v9576ShowAutoSettings());
        ctlRow1.addView(bLive, colSp);
        ctlRow1.addView(bLink, colEnd);
        card.addView(ctlRow1, gap);

        android.widget.LinearLayout ctlRow2 = new android.widget.LinearLayout(this);
        ctlRow2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bLong = v95157Btn(
            longOn ? "▲ Long: Açık" : "▲ Long: Kapalı",
            longOn ? android.graphics.Color.rgb(6, 78, 59) : android.graphics.Color.rgb(30, 41, 59),
            longOn ? android.graphics.Color.rgb(16, 185, 129) : android.graphics.Color.rgb(71, 85, 105),
            android.graphics.Color.WHITE, 11.2f
        );
        bLong.setOnClickListener(tapLong -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("longEnabled", !longOn); v95153Send(sp, p, "LONG: " + (!longOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bShort = v95157Btn(
            shortOn ? "▼ Short: Açık" : "▼ Short: Kapalı",
            shortOn ? android.graphics.Color.rgb(127, 29, 29) : android.graphics.Color.rgb(30, 41, 59),
            shortOn ? android.graphics.Color.rgb(248, 113, 113) : android.graphics.Color.rgb(71, 85, 105),
            android.graphics.Color.WHITE, 11.2f
        );
        bShort.setOnClickListener(tapShort -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("shortEnabled", !shortOn); v95153Send(sp, p, "SHORT: " + (!shortOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bCmd = v95157Btn(
            cmdOn ? "🎯 Komutan: Açık" : "🎯 Komutan: Kapalı",
            cmdOn ? android.graphics.Color.rgb(30, 64, 175) : android.graphics.Color.rgb(30, 41, 59),
            cmdOn ? android.graphics.Color.rgb(96, 165, 250) : android.graphics.Color.rgb(71, 85, 105),
            android.graphics.Color.WHITE, 11.2f
        );
        bCmd.setOnClickListener(tapCmd -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("commanderScan", !cmdOn); v95153Send(sp, p, "Komutan Tarama: " + (!cmdOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        ctlRow2.addView(bLong, colSp);
        ctlRow2.addView(bShort, colSp);
        ctlRow2.addView(bCmd, colEnd);
        card.addView(ctlRow2, gap);

        android.widget.LinearLayout ctlRow3 = new android.widget.LinearLayout(this);
        ctlRow3.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bChart = v95157Btn("📊 Grafik", android.graphics.Color.rgb(14, 116, 144), android.graphics.Color.rgb(56, 189, 248), android.graphics.Color.WHITE, 11.5f);
        bChart.setOnClickListener(tapChart -> v95155ChartPickerDialog(st));
        Button bCfg = v95157Btn("⚙ Ayarlar", android.graphics.Color.rgb(30, 41, 59), android.graphics.Color.rgb(100, 116, 139), android.graphics.Color.WHITE, 11.5f);
        bCfg.setOnClickListener(tapCfg -> v95153ConfigDialog(sp, cfg));
        Button bRef = v95157Btn("🔄 Yenile", android.graphics.Color.rgb(15, 118, 110), android.graphics.Color.rgb(45, 212, 191), android.graphics.Color.WHITE, 11.5f);
        bRef.setOnClickListener(tapRef -> v95155ManualRefresh(sp));
        ctlRow3.addView(bChart, colSp);
        ctlRow3.addView(bCfg, colSp);
        ctlRow3.addView(bRef, colEnd);
        card.addView(ctlRow3, gap);

        android.widget.LinearLayout ctlRow4 = new android.widget.LinearLayout(this);
        ctlRow4.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        Button bTest = v95157Btn(
            testOn ? "🧪 Test: Açık" : "🧪 Test: Kapalı",
            testOn ? android.graphics.Color.rgb(22, 101, 52) : android.graphics.Color.rgb(30, 41, 59),
            testOn ? android.graphics.Color.rgb(74, 222, 128) : android.graphics.Color.rgb(71, 85, 105),
            android.graphics.Color.WHITE, 11.5f
        );
        bTest.setOnClickListener(tapTest -> { try { org.json.JSONObject p = new org.json.JSONObject(); p.put("test", !testOn); v95153Send(sp, p, "SPARTACUS TEST: " + (!testOn ? "AÇIK" : "KAPALI")); } catch (Throwable ignored) {} });
        Button bApiTools = v95157Btn("🔑 API & PC", android.graphics.Color.rgb(39, 39, 42), android.graphics.Color.rgb(113, 113, 122), android.graphics.Color.WHITE, 11.5f);
        bApiTools.setOnClickListener(tapApi -> v95157OpenApiAndToolsDialog(sp));
        Button bUpd = v95157Btn("⬆ Güncelle", android.graphics.Color.rgb(30, 64, 175), android.graphics.Color.rgb(96, 165, 250), android.graphics.Color.WHITE, 11.5f);
        bUpd.setOnClickListener(tapUpd -> v95156OpenUpdateDialog(sp, st));
        ctlRow4.addView(bTest, colSp);
        ctlRow4.addView(bApiTools, colSp);
        ctlRow4.addView(bUpd, colEnd);
        card.addView(ctlRow4, gap);

        // 4) OPEN POSITIONS COCKPIT WITH EXPLICIT Xx KALDIRAÇ BADGE, 5-STAGE RAIL & LIVE CHART
        android.widget.LinearLayout openBox = v95157PanelBox(
            android.graphics.Color.rgb(18, 25, 42),
            openCount > 0 ? gold : android.graphics.Color.rgb(51, 65, 85),
            12
        );
        openBox.addView(text("📈 AÇIK SPARTACUS POZİSYONLARI (" + openCount + "/" + cfg.optInt("maxPositions", 2) + ")", 12.5f, android.graphics.Color.WHITE, true));
        if (openCount == 0) {
            openBox.addView(text("Açık pozisyon yok — Top-3 (1 slot yedekli) ve 15dk Komutan 5 dişli taramada.", 11.5f, android.graphics.Color.rgb(148, 163, 184), false));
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
                boolean isT3 = lotObj.optBoolean("top3Arena", false);
                String phase = lotObj.optString("stopPhase", "KORUMA");

                android.widget.LinearLayout rowHead = new android.widget.LinearLayout(this);
                rowHead.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                android.widget.LinearLayout.LayoutParams pr = new android.widget.LinearLayout.LayoutParams(-2, -2);
                pr.setMargins(0, dp(6), dp(6), 0);
                rowHead.addView(v95155Pill(("LONG".equals(lSide) ? "▲ " : "▼ ") + lSym.replace("USDT", "") + " " + lSide,
                    "LONG".equals(lSide) ? android.graphics.Color.rgb(22, 101, 52) : android.graphics.Color.rgb(153, 27, 27), android.graphics.Color.WHITE), pr);
                rowHead.addView(v95155Pill(lLev + "x KALDIRAÇ", android.graphics.Color.rgb(180, 83, 9), android.graphics.Color.rgb(254, 240, 138)), pr);
                rowHead.addView(v95155Pill(isT3 ? "⚡ TOP-3" : "🧭 STANDART", android.graphics.Color.rgb(30, 58, 138), android.graphics.Color.rgb(191, 219, 254)), pr);
                openBox.addView(rowHead);

                int pCol = pnlR >= 0 ? android.graphics.Color.rgb(74, 222, 128) : android.graphics.Color.rgb(248, 113, 113);
                android.widget.TextView pnlTv = text(String.format(java.util.Locale.US, "%+.2f $  (%+.1f%% ROI)  •  %s  •  Tepe %s",
                    estUsd, roiPct, v95155R(pnlR), v95155R(mfeR)), 14f, pCol, true);
                pnlTv.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                openBox.addView(pnlTv);
                openBox.addView(text(String.format(java.util.Locale.US, "Büyüklük: %.0f USDT (Marj %.0f $ × %dx) • Stop: %s",
                    notional, lMargin, lLev, lotObj.optString("stopBasis", lotObj.optString("setup", "—"))), 11f, android.graphics.Color.rgb(203, 213, 225), false));

                double ePx = lotObj.optDouble("entry", Double.NaN), mk = lotObj.optDouble("curPx", Double.NaN), stPx = lotObj.optDouble("stop", Double.NaN), tpPx = lotObj.optDouble("target", Double.NaN);
                String liqStr = "";
                org.json.JSONObject liqObj = lotObj.optJSONObject("liquidation");
                if (liqObj != null && liqObj.optBoolean("current", false) && liqObj.optDouble("liquidationPrice", 0) > 0) {
                    liqStr = " • Liq " + v95155Px(liqObj.optDouble("liquidationPrice", 0));
                }
                openBox.addView(text("Giriş " + v95155Px(ePx) + " → Anlık " + v95155Px(mk) + "\nStop " + v95155Px(stPx) + " (" + phase + ") • Hedef " + v95155Px(tpPx) + liqStr,
                    11.5f, android.graphics.Color.rgb(191, 219, 254), false));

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
                    android.widget.ProgressBar pbar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
                    pbar.setMax(1000);
                    double frac = Math.max(0.0, Math.min(1.0, (mk - stPx) / (tpPx - stPx)));
                    pbar.setProgress((int) Math.round(frac * 1000.0));
                    pbar.setProgressTintList(android.content.res.ColorStateList.valueOf(pCol));
                    android.widget.LinearLayout.LayoutParams blp = new android.widget.LinearLayout.LayoutParams(-1, dp(8));
                    blp.setMargins(0, dp(4), 0, dp(4));
                    openBox.addView(pbar, blp);
                }

                Button bPosChart = v95157Btn("📊 " + lSym.replace("USDT", "") + " Canlı 15dk Grafiği Aç", android.graphics.Color.rgb(14, 116, 144), android.graphics.Color.rgb(56, 189, 248), android.graphics.Color.WHITE, 11.5f);
                bPosChart.setOnClickListener(tapPosChart -> v95155OpenChartDialog(lSym, "15m"));
                openBox.addView(bPosChart, new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT));
            }
        }
        card.addView(openBox, gap);

        // 5) UNCLIPPED 6-TAB SCROLLABLE PILL DECK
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
                selTab ? android.graphics.Color.rgb(180, 83, 9) : android.graphics.Color.rgb(23, 33, 54),
                selTab ? android.graphics.Color.rgb(250, 204, 21) : android.graphics.Color.rgb(51, 65, 85),
                android.graphics.Color.WHITE, 11f
            );
            tb.setPadding(dp(12), dp(8), dp(12), dp(8));
            android.widget.LinearLayout.LayoutParams tlp = new android.widget.LinearLayout.LayoutParams(-2, -2);
            tlp.setMargins(0, 0, dp(6), 0);
            tb.setOnClickListener(tapTab -> {
                sp.edit().putInt("v95155_tab", tabIdx).apply();
                try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
            });
            tabRow.addView(tb, tlp);
        }
        hsv.addView(tabRow);
        card.addView(hsv, gap);

        android.widget.LinearLayout panel = v95157PanelBox(android.graphics.Color.rgb(15, 22, 38), android.graphics.Color.rgb(51, 65, 85), 12);

        if (activeTab == 0) {
            if (top3Arena != null) {
                StringBuilder t3 = new StringBuilder("⚡ TOP-3 ARENA CANLI NÖBETÇİ");
                if (top3Arena.optBoolean("slotReservedForTop3", false)) t3.append(" • [1 SLOT VIP AYRILDI]");
                org.json.JSONArray at3 = top3Arena.optJSONArray("activeTop3");
                if (at3 != null && at3.length() > 0) {
                    for (int ai = 0; ai < at3.length(); ai++) {
                        org.json.JSONObject ax = at3.optJSONObject(ai); if (ax == null) continue;
                        t3.append("\n#").append(ax.optInt("rank", ai + 1)).append(" ").append(ax.optString("sym", "").replace("USDT", ""))
                          .append(String.format(java.util.Locale.US, " %+.1f%%", ax.optDouble("chg24", 0)))
                          .append(" • ").append(ax.optBoolean("triggered", false) ? ("🔥 " + ax.optString("agent", "") + " " + ax.optString("side", "")) : ax.optString("summaryTr", "izleniyor"));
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
                for (int gi = 0; gi < gears.length(); gi++) {
                    org.json.JSONObject gItem = gears.optJSONObject(gi); if (gItem == null) continue;
                    gb.append("\n").append(gItem.optBoolean("ok", false) ? "✓ " : "• ").append(gi + 1).append(". ").append(gItem.optString("ad", gItem.optString("id", ""))).append(": ").append(gItem.optString("ozet", "—"));
                }
                panel.addView(text(gb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), gap);
            }
            Button bGuideTab = v95157Btn("📖 SPARTACUS 5 Dişli Rehberini Aç", android.graphics.Color.rgb(49, 46, 129), android.graphics.Color.rgb(129, 140, 248), android.graphics.Color.WHITE, 11.5f);
            bGuideTab.setOnClickListener(tapGuide -> v95155GuideDialog(st));
            panel.addView(bGuideTab, gap);
        } else if (activeTab == 1) {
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
                Button bc = v95157Btn("📊 " + cSym + " Grafiğini Aç (1m–4h)", android.graphics.Color.rgb(14, 116, 144), android.graphics.Color.rgb(56, 189, 248), android.graphics.Color.WHITE, 11.5f);
                bc.setOnClickListener(tapLastChart -> v95155OpenChartDialog(cSym, "15m"));
                panel.addView(bc, gap);
            } else if (ch != null) {
                final String cSym = ch.optString("sym", "BTC");
                panel.addView(text("📈 İNSAN GÖZÜ GRAFİK OKUMA: " + cSym + " • OB " + ch.optInt("ob", 0) + " • FVG " + ch.optInt("fvg", 0) + " • BOS " + ch.optString("bos", "—"), 11.5f, android.graphics.Color.rgb(159, 227, 255), false));
            }
            org.json.JSONArray uni = st.optJSONArray("universe");
            panel.addView(text("🎯 TOP 6 + ADAY RADARI (" + (uni == null ? 0 : uni.length()) + " coin • dokun = grafik)", 12f, gold, true), gap);
            if (uni != null && uni.length() > 0) {
                android.widget.LinearLayout.LayoutParams rGap = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
                rGap.setMargins(0, dp(4), 0, 0);
                for (int ui = 0; ui < Math.min(16, uni.length()); ui++) {
                    org.json.JSONObject uItem = uni.optJSONObject(ui); if (uItem == null) continue;
                    final String uSym = uItem.optString("sym", "");
                    String tier = uItem.optString("tier", "");
                    String tag = "TOP6".equals(tier) ? "TOP6" : ("ADAY".equals(tier) ? "ADAY" : "VOL");
                    String why = !uItem.optString("setup", "").isEmpty() && !"null".equals(uItem.optString("setup", ""))
                        ? (uItem.optString("side", "") + " " + uItem.optString("setup", ""))
                        : v95155SkipTr(uItem.optString("skipReason", ""));
                    Button rowBtn = v95157Btn(
                        String.format(java.util.Locale.US, "[%s #%d] %s %+.1f%% • %s", tag, uItem.optInt("rank", ui + 1), uSym.replace("USDT", ""), uItem.optDouble("chg24", 0), why),
                        android.graphics.Color.rgb(22, 31, 50), android.graphics.Color.rgb(45, 62, 95), android.graphics.Color.rgb(226, 232, 240), 10.5f
                    );
                    rowBtn.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                    rowBtn.setOnClickListener(tapUniChart -> v95155OpenChartDialog(uSym, "15m"));
                    panel.addView(rowBtn, rGap);
                }
            }
        } else if (activeTab == 2) {
            StringBuilder eb = new StringBuilder("🛡 EV KAPISI & TÜM GÜVENLİK KALKANLARI");
            if (evCal != null) {
                eb.append(String.format(java.util.Locale.US, "\nEV Kapısı: WIN %.2fR • minEV %+.2fR • minGüven %.2f",
                    evCal.optDouble("winR", 1.25), evCal.optDouble("minEvR", 0.05), evCal.optDouble("minConfidence", 0.04)));
                org.json.JSONObject sh = evCal.optJSONObject("shadowCalibration");
                if (sh != null) eb.append("\nEmpirical Bayes: ").append(sh.optInt("samples", sh.optInt("resolvedSamples", 0))).append(" örnek");
                org.json.JSONObject rg = evCal.optJSONObject("earlyExitRegret");
                if (rg != null) eb.append(" • Erken Çıkış Pişmanlığı: ").append(rg.optInt("n", rg.optInt("regretCount", 0))).append(" işlem");
            }
            if (tel != null) {
                eb.append("\n\n⚙ CANLI MOTOR SAYAÇLARI")
                  .append("\nTarama: ").append(tel.optInt("scans", 0)).append(" • Kurulum: ").append(tel.optInt("setupsFound", 0))
                  .append(" • Top-3 Tetik: ").append(tel.optInt("top3Triggers", 0)).append(" • Top-3 Giriş: ").append(tel.optInt("top3Entries", 0))
                  .append("\nFeyk Kalkanı: ").append(tel.optInt("fakeMoveShields", 0))
                  .append(" • 03:00 Kalkanı: ").append(tel.optInt("dailyCloseBlocks", 0) + tel.optInt("fundingSettlementBlocks", 0))
                  .append(" • Kurumsal Ret: ").append(tel.optInt("institutionalBlocks", 0))
                  .append("\nStop Taşıma: ").append(tel.optInt("stopMoves", 0))
                  .append(" • Kısmi Kâr: ").append(tel.optInt("partialTps", 0))
                  .append(" • Maker/Taker: ").append(tel.optInt("makerFills", 0)).append("/").append(tel.optInt("marketFills", 0));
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
                eb.append("\nTam telemetri için 🔄 Yenile butonuna basın.");
            }
            panel.addView(text(eb.toString(), 11.5f, android.graphics.Color.rgb(191, 219, 254), false));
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
                        if (mi > 0) cb.append(" • ");
                        boolean okM = mItem.has("healthy") ? mItem.optBoolean("healthy", false) : mItem.optBoolean("ok", false);
                        cb.append(okM ? "✓" : "×").append(mItem.optString("id", ""));
                    }
                }
                org.json.JSONObject lvCm = cm.optJSONObject("lastVote") != null ? cm.optJSONObject("lastVote") : cm.optJSONObject("last");
                if (lvCm != null) cb.append("\nSon oy: ").append(lvCm.optString("sym", "")).append(" → ").append(lvCm.optString("majority", lvCm.optString("maj", "—")))
                    .append(" (").append(lvCm.optInt("approve", lvCm.optInt("app", 0))).append("/").append(lvCm.optInt("voters", lvCm.optInt("n", 0))).append(")");
                panel.addView(text(cb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), gap);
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
                panel.addView(text(db.toString(), 11f, android.graphics.Color.rgb(191, 219, 254), false), gap);
            }
            org.json.JSONArray autos = st.optJSONArray("recentAutopsies") != null ? st.optJSONArray("recentAutopsies") : st.optJSONArray("autopsies");
            if (autos != null && autos.length() > 0) {
                StringBuilder ab = new StringBuilder("🧠 SON BEYİN OTOPSİLERİ");
                for (int au = 0; au < Math.min(6, autos.length()); au++) {
                    org.json.JSONObject auItem = autos.optJSONObject(au); if (auItem == null) continue;
                    String txt = auItem.optString("autopsyTr", auItem.optString("txt", ""));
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

main = main[:card_bounds[0]] + new_pro_ui + main[card_bounds[1]:]

if '// ' + MARKER not in main:
    main = main.rstrip('\n') + '\n// ' + MARKER + '\n'
if '// ' + MARKER not in client:
    client = client.rstrip('\n') + '\n// ' + MARKER + '\n'

MAIN.write_text(main, encoding='utf-8')
CLIENT.write_text(client, encoding='utf-8')

build = re.sub(r'versionCode\s+(\d+)', lambda m: 'versionCode ' + str(int(m.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.151-r2544.264-spartacus-pro'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print(MARKER + '_SOURCE_OK')
