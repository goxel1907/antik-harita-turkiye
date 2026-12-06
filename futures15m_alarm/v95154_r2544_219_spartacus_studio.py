"""R2544.219 APK 9.5.147: SPARTACUS STUDIO mobile upgrade.
- Opens user sizing freedom (margin 1-100000 $, leverage 1-50x, maxPositions 1-20).
- Displays JEV Commander banner & live speech, Top 6 + Top 1-2-3 Aday Radar, Human-Eye Chart Reading
  (Formations, OB, FVG, Fibo OTE, Trendlines, BOS, Sweep), 9 Agents/Workers, and ALL healthy free models.
- Clean Studio focus by default: hides redundant legacy cards in V95152_SECTIONS (user can toggle back anytime).
- Phone NEVER places orders directly (PC-only, fail-closed).
"""
from pathlib import Path
import re

APP = Path('/tmp/futures15m-build/Futures15mAlarm')
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95154_R2544_219_SPARTACUS_STUDIO'


def replace(s, old, new):
    if s.count(old) != 1:
        raise RuntimeError('V95154 anchor mismatch (%d): %s' % (s.count(old), old[:100]))
    return s.replace(old, new, 1)


main = MAIN.read_text(encoding='utf-8')
build = BUILD.read_text(encoding='utf-8')
if 'V95153_R2544_218_SPARTACUS' not in main:
    raise RuntimeError('V95154 requires V95153')
if MARKER in main:
    raise RuntimeError('V95154 already applied')

# 1) Clean Studio focus by default in Bölümler (keep SPARTACUS + Open Position default ON; legacy cards default OFF)
for tag, label in [
    ('v95132_lanes_card', 'Hatlar (PC seçimi)'),
    ('v95149_kesif_card', 'KEŞİF-SÖZ / beyin'),
    ('v95127_desk_card', 'Pozisyon masası'),
    ('v9549_recent_real_trades', 'Son gerçek işlemler'),
    ('v9558_signal_journal_card', 'Sinyal defteri'),
]:
    main = replace(main, f'        {{"{tag}", "{label}", "1"}},', f'        {{"{tag}", "{label}", "0"}},')

# 2) Full user sizing freedom labels in v95153ConfigDialog (1-100000 $, 1-50x, 1-20 max positions)
main = replace(
    main,
    '        box.addView(text("Marj (USDT, 5-10000):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMargin);\n'
    '        box.addView(text("Kaldıraç (10-25x):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edLev);\n'
    '        box.addView(text("En çok eşzamanlı lot (1-5):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMax);',
    '        box.addView(text("Marj (USDT, 1-100000):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMargin);\n'
    '        box.addView(text("Kaldıraç (1-50x):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edLev);\n'
    '        box.addView(text("En çok eşzamanlı pozisyon (1-20):", 12f, android.graphics.Color.LTGRAY, false)); box.addView(edMax);'
)

# 2b) Direct one-click SPARTACUS CANLI BAŞLAT / DURDUR (turns off legacy lanes + arms GO_LIVE directly from SPARTACUS card!)
main = replace(
    main,
    '        if (cur) {\n'
    '            try {\n'
    '                org.json.JSONObject p = new org.json.JSONObject(); p.put("live", false);\n'
    '                v95153Send(sp, p, "SPARTACUS CANLI kapatıldı.");\n'
    '            } catch (Throwable ignored) {}\n'
    '            return;\n'
    '        }',
    '        if (cur) {\n'
    '            v95132Io.execute(() -> {\n'
    '                String stopMsg;\n'
    '                try {\n'
    '                    org.json.JSONObject p = new org.json.JSONObject(); p.put("live", false); p.put("test", false);\n'
    '                    BrainHubClient.setSpartacus(this, p);\n'
    '                    BrainHubClient.runControl(this, "STOP", false);\n'
    '                    stopMsg = "⏹ SPARTACUS CANLI kapatıldı ve durduruldu.";\n'
    '                } catch (Throwable e) { stopMsg = "Durdurma hatası: " + V95113PcTruth.err(e); }\n'
    '                v95132Done(sp, stopMsg);\n'
    '            });\n'
    '            return;\n'
    '        }'
)
main = replace(
    main,
    '            .setPositiveButton("AÇ - GERÇEK PARA", (d, w) -> {\n'
    '                try {\n'
    '                    org.json.JSONObject p = new org.json.JSONObject(); p.put("live", true);\n'
    '                    v95153Send(sp, p, "PC onayı: SPARTACUS CANLI anahtarı AÇIK.");\n'
    '                } catch (Throwable ignored) {}\n'
    '            })',
    '            .setPositiveButton("AÇ - GERÇEK PARA", (d, w) -> v95132Io.execute(() -> {\n'
    '                String liveMsg;\n'
    '                try {\n'
    '                    org.json.JSONObject off = new org.json.JSONObject(); off.put("normal", false); off.put("top3", false); off.put("zirve5", false); off.put("kesif", false);\n'
    '                    try { BrainHubClient.selectLanesBody(this, off, false); } catch (Throwable ignored) {}\n'
    '                    org.json.JSONObject p = new org.json.JSONObject(); p.put("enabled", true); p.put("live", true); p.put("test", false);\n'
    '                    org.json.JSONObject sOut = BrainHubClient.setSpartacus(this, p);\n'
    '                    if (sOut == null || !sOut.optBoolean("ok", false)) {\n'
    '                        liveMsg = "SPARTACUS ayarı kaydedilemedi: " + (sOut == null ? "PC cevapsız" : sOut.optString("error", "hata"));\n'
    '                    } else {\n'
    '                        org.json.JSONObject rOut = BrainHubClient.runControl(this, "GO_LIVE", true);\n'
    '                        liveMsg = (rOut != null && rOut.optBoolean("ok", false))\n'
    '                            ? "⚔️ SPARTACUS CANLI BAŞLADI (eski hatlar kapatıldı)."\n'
    '                            : ("CANLI başlatılamadı: " + V95113PcTruth.reasons(rOut));\n'
    '                    }\n'
    '                } catch (Throwable e) { liveMsg = "CANLI başlatma hatası: " + V95113PcTruth.err(e); }\n'
    '                v95132Done(sp, liveMsg);\n'
    '            }))'
)

# 3) Enrich SPARTACUS top card with JEV Commander banner, Human-Eye Chart Reading, Top 6+Aday Radar, Agents & Free Model Table
studio_block = r'''        // V95154_R2544_219_SPARTACUS_STUDIO: JEV Komutanı + İnsan Gözü Grafik + Top 6/Aday + Ajanlar + Ücretsiz Model Masası
        org.json.JSONObject jev = st.optJSONObject("jev");
        if (jev != null) {
            String jLine = "🛡 JEV KOMUTANI • " + (jev.optBoolean("ok", false) ? "KOMUTA AKTİF" : "UYARI / YEDEKTE")
                + " • karar " + jev.optInt("okC", 0) + "/" + jev.optInt("calls", 0) + " • ret " + jev.optInt("rej", 0)
                + (jev.has("rem") && !jev.isNull("rem") ? String.format(java.util.Locale.US, " • bütçe %.3f $", jev.optDouble("rem", 0)) : "")
                + "\n“" + jev.optString("quote", "Top 6 + Aday avı devrede.") + "”";
            android.widget.TextView jv = text(jLine, 12f, android.graphics.Color.rgb(255, 228, 181), true);
            jv.setPadding(dp(10), dp(8), dp(10), dp(8));
            android.graphics.drawable.GradientDrawable jbg = new android.graphics.drawable.GradientDrawable();
            jbg.setCornerRadius(dp(10)); jbg.setColor(android.graphics.Color.rgb(42, 14, 22));
            jbg.setStroke(dp(1), android.graphics.Color.rgb(220, 38, 38));
            jv.setBackground(jbg);
            card.addView(jv, gap);
        }
        org.json.JSONObject ch = st.optJSONObject("chart");
        if (ch != null) {
            org.json.JSONArray fms = ch.optJSONArray("formations");
            StringBuilder fm = new StringBuilder();
            if (fms != null) for (int i = 0; i < fms.length(); i++) { if (i > 0) fm.append(", "); fm.append(fms.optString(i, "")); }
            String cLine = "📈 İNSAN GÖZÜ GRAFİK OKUMA: " + ch.optString("sym", "—")
                + (ch.optString("setup", "").isEmpty() ? "" : " • " + ch.optString("side", "") + " " + ch.optString("setup", ""))
                + "\nFormasyon: " + (fm.length() > 0 ? fm.toString() : "taranıyor")
                + " • OB: " + ch.optInt("ob", 0) + " • FVG: " + ch.optInt("fvg", 0) + " • Trend: " + ch.optInt("tl", 0)
                + "\nFibo OTE: " + (ch.optBoolean("ote", false) ? "BÖLGEDE ✓" : ch.optString("zone", "—"))
                + " • BOS: " + ch.optString("bos", "—") + " • Sıkışma: " + ch.optString("sq", "OFF")
                + (ch.optString("sweep", "").isEmpty() || "null".equals(ch.optString("sweep", "")) ? "" : " • Sweep: " + ch.optString("sweep", ""));
            card.addView(text(cLine, 11.5f, android.graphics.Color.rgb(159, 227, 255), false), gap);
        }
        org.json.JSONArray uni = st.optJSONArray("universe");
        if (uni != null && uni.length() > 0) {
            StringBuilder ub = new StringBuilder("🎯 TOP 6 YÜKSELEN + TOP 1-2-3 ADAY RADARI (" + uni.length() + " coin)");
            for (int i = 0; i < Math.min(8, uni.length()); i++) {
                org.json.JSONObject u = uni.optJSONObject(i); if (u == null) continue;
                ub.append("\n[").append("TOP6".equals(u.optString("tier")) ? "TOP 6" : "ADAY").append("] ")
                  .append(u.optString("sym", "")).append(" #").append(u.optInt("rank", 0))
                  .append(String.format(java.util.Locale.US, " %+.1f%%", u.optDouble("chg24", 0)))
                  .append(u.has("spr") && !u.isNull("spr") ? String.format(java.util.Locale.US, " • %.1fbps", u.optDouble("spr", 0)) : "")
                  .append(!u.optString("setup", "").isEmpty() && !"null".equals(u.optString("setup", "")) ? (" • " + u.optString("side", "") + " " + u.optString("setup", "")) : "");
            }
            card.addView(text(ub.toString(), 11f, android.graphics.Color.rgb(254, 240, 138), false), gap);
        }
        org.json.JSONObject cm = st.optJSONObject("committee");
        if (cm != null) {
            StringBuilder cb = new StringBuilder("🏛️ ÜCRETSİZ MODEL MASASI: " + cm.optInt("healthy", 0) + "/" + cm.optInt("total", 0) + " sağlıklı & tutarlı");
            org.json.JSONArray ms = cm.optJSONArray("models");
            if (ms != null) {
                cb.append("\n");
                for (int i = 0; i < Math.min(8, ms.length()); i++) {
                    org.json.JSONObject m = ms.optJSONObject(i); if (m == null) continue;
                    if (i > 0) cb.append(" • ");
                    cb.append(m.optBoolean("ok", false) ? "✓" : "×").append(m.optString("id", ""));
                }
            }
            org.json.JSONObject lv = cm.optJSONObject("last");
            if (lv != null) cb.append("\nSon oy: ").append(lv.optString("sym", "")).append(" → ").append(lv.optString("maj", "—")).append(" (").append(lv.optInt("app", 0)).append("/").append(lv.optInt("n", 0)).append(")");
            card.addView(text(cb.toString(), 11f, android.graphics.Color.rgb(167, 243, 208), false), gap);
        }
        org.json.JSONArray ags = st.optJSONArray("agents");
        if (ags != null && ags.length() > 0) {
            StringBuilder ab2 = new StringBuilder("🤖 AJANLAR & OFİS ÇALIŞANLARI (" + ags.length() + ")");
            for (int i = 0; i < Math.min(9, ags.length()); i++) {
                org.json.JSONObject ag = ags.optJSONObject(i); if (ag == null) continue;
                ab2.append("\n• ").append(ag.optString("rol", ag.optString("id", ""))).append(": ").append(ag.optString("durum", "")).append(" — ").append(ag.optString("not", ""));
            }
            card.addView(text(ab2.toString(), 10.5f, android.graphics.Color.rgb(203, 213, 225), false), gap);
        }
'''

main = replace(
    main,
    '        // 8 Çark Durumu\n',
    studio_block + '\n        // 8 Çark Durumu\n'
)

MAIN.write_text(main, encoding='utf-8')
build = re.sub(r'versionCode\s+(\d+)', lambda x: 'versionCode ' + str(int(x.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.147-r2544.219-spartacus-studio'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print('V95154_R2544_219_SPARTACUS_STUDIO_SOURCE_OK')
