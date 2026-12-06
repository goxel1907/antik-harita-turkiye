"""R2544.260 APK 9.5.150: In-App APK & PC Update Checker + 1-Tap Download Banner.

Upgrades on top of V95155 (9.5.149):
- BrainHubClient.checkUpdateManifest(c, force): checks connected PC /setup/update-status
  and public signed jev-update-manifest.json (HTTPS GET, 10-minute cache unless forced).
- MainActivity: shows an automatic update banner whenever a newer APK (> 9.5.150) or
  PC R2544.xxx release is published, plus a 1-tap Update button in SPARTACUS Theater.
- Preserves R2539 PC-only / fail-closed strictly: NEVER touches /live/execute or ports.
"""
from pathlib import Path
import os
import re

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN = J / 'MainActivity.java'
CLIENT = J / 'BrainHubClient.java'
BUILD = APP / 'app/build.gradle'
MARKER = 'V95156_R2544_260_AUTO_UPDATE'


def replace(s, old, new):
    cnt = s.count(old)
    if cnt != 1:
        raise RuntimeError(f'{MARKER} anchor mismatch ({cnt}): {old[:110]}')
    return s.replace(old, new, 1)


main = MAIN.read_text(encoding='utf-8')
client = CLIENT.read_text(encoding='utf-8')
build = BUILD.read_text(encoding='utf-8')

if 'V95155_R2544_255_SPARTACUS_THEATER' not in main:
    raise RuntimeError(f'{MARKER} requires V95155')
if MARKER in main or MARKER in client:
    raise RuntimeError(f'{MARKER} already applied')
if 'ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY' not in client:
    raise RuntimeError(f'{MARKER} PC-only boundary missing')

client_methods = r'''    // V95156_R2544_260_AUTO_UPDATE: PC & public manifest update checker (GET-only).
    public static final String LOCAL_APK_VERSION = "9.5.150";
    public static final String PUBLIC_UPDATE_MANIFEST_URL = "https://raw.githubusercontent.com/goxel1907/antik-harita-turkiye/futures15m-alarm-public-build/jev-update-manifest.json";

    public static JSONObject checkUpdateManifest(Context c, boolean force) {
        if (c == null) return null;
        SharedPreferences updSp = c.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
        long nowMs = System.currentTimeMillis();
        long prevTs = updSp.getLong("r2544_260_update_info_ts", 0L);
        if (!force && nowMs - prevTs < 600000L) {
            String cachedStr = updSp.getString("r2544_260_update_info", "");
            if (!cachedStr.isEmpty()) {
                try { return new JSONObject(cachedStr); } catch (Throwable ignored) {}
            }
        }
        JSONObject merged = new JSONObject();
        try {
            if (configured(c)) {
                JSONObject pcUpd = get(c, "/setup/update-status");
                if (pcUpd != null && pcUpd.optBoolean("ok", false)) {
                    merged.put("pcRelease", pcUpd.optString("currentPcRelease", ""));
                    JSONObject lat = pcUpd.optJSONObject("latest");
                    if (lat != null) {
                        merged.put("latestPcRelease", lat.optString("pcRelease", ""));
                        merged.put("apkVersion", lat.optString("apkVersion", ""));
                        merged.put("apkUrl", lat.optString("apkUrl", ""));
                        merged.put("driveFolderUrl", lat.optString("driveFolderUrl", ""));
                        merged.put("notesTr", lat.optString("notesTr", ""));
                    }
                    merged.put("pcUpdateAvailable", pcUpd.optBoolean("pcUpdateAvailable", false));
                    merged.put("apkUpdateAvailable", pcUpd.optBoolean("apkUpdateAvailable", false));
                    if (merged.optString("driveFolderUrl", "").isEmpty()) {
                        merged.put("driveFolderUrl", pcUpd.optString("driveFolderUrl", ""));
                    }
                    if (merged.optString("apkUrl", "").isEmpty()) {
                        merged.put("apkUrl", pcUpd.optString("apkDownloadUrl", ""));
                    }
                }
            }
        } catch (Throwable ignored) {}
        HttpURLConnection updConn = null;
        try {
            updConn = (HttpURLConnection) new URL(PUBLIC_UPDATE_MANIFEST_URL).openConnection();
            updConn.setRequestMethod("GET");
            updConn.setConnectTimeout(5000);
            updConn.setReadTimeout(8000);
            updConn.setRequestProperty("Accept", "application/json");
            if (updConn.getResponseCode() >= 200 && updConn.getResponseCode() < 300) {
                try (InputStream updIn = updConn.getInputStream(); ByteArrayOutputStream updOut = new ByteArrayOutputStream()) {
                    byte[] updBuf = new byte[4096];
                    int updRead;
                    while ((updRead = updIn.read(updBuf)) != -1) {
                        updOut.write(updBuf, 0, updRead);
                        if (updOut.size() > 131072) break;
                    }
                    JSONObject pubMf = new JSONObject(updOut.toString("UTF-8"));
                    if (!pubMf.optString("apkVersion", "").isEmpty()) merged.put("apkVersion", pubMf.optString("apkVersion", ""));
                    if (!pubMf.optString("apkUrl", "").isEmpty()) merged.put("apkUrl", pubMf.optString("apkUrl", ""));
                    if (!pubMf.optString("pcRelease", "").isEmpty()) merged.put("latestPcRelease", pubMf.optString("pcRelease", ""));
                    if (!pubMf.optString("driveFolderUrl", "").isEmpty()) merged.put("driveFolderUrl", pubMf.optString("driveFolderUrl", ""));
                    if (!pubMf.optString("notesTr", "").isEmpty()) merged.put("notesTr", pubMf.optString("notesTr", ""));
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (updConn != null) updConn.disconnect();
        }
        try { merged.put("checkedAtMs", nowMs); } catch (Throwable ignored) {}
        updSp.edit()
            .putString("r2544_260_update_info", merged.toString())
            .putLong("r2544_260_update_info_ts", nowMs)
            .apply();
        return merged;
    }

    public static void refreshSpartacusRich(Context c) {'''

client = replace(client, '    public static void refreshSpartacusRich(Context c) {', client_methods)
client = replace(
    client,
    '        if (now - sp.getLong("r2544_255_real_wallet_ts", 0L) >= 20000L) {\n'
    '            try { realWallet(c); } catch (Throwable ignored) {}\n'
    '        }\n'
    '    }\n',
    '        if (now - sp.getLong("r2544_255_real_wallet_ts", 0L) >= 20000L) {\n'
    '            try { realWallet(c); } catch (Throwable ignored) {}\n'
    '        }\n'
    '        try { checkUpdateManifest(c, false); } catch (Throwable ignored) {}\n'
    '    }\n'
)

main_helpers = r'''    // V95156_R2544_260_AUTO_UPDATE: In-App APK & PC update banner + 1-tap download dialog.
    private static boolean v95156IsNewerVer(String remoteVer, String localVer) {
        if (remoteVer == null || remoteVer.trim().isEmpty()) return false;
        String[] ra = remoteVer.trim().replaceAll("-.*$", "").split("\\.");
        String[] la = (localVer == null ? "0.0.0" : localVer.trim().replaceAll("-.*$", "")).split("\\.");
        int nParts = Math.max(ra.length, la.length);
        for (int idx = 0; idx < nParts; idx++) {
            int rv = 0;
            int lv = 0;
            try { if (idx < ra.length) rv = Integer.parseInt(ra[idx].replaceAll("[^0-9]", "")); } catch (Throwable ignored) {}
            try { if (idx < la.length) lv = Integer.parseInt(la[idx].replaceAll("[^0-9]", "")); } catch (Throwable ignored) {}
            if (rv != lv) return rv > lv;
        }
        return false;
    }

    private void v95156OpenUpdateDialog(final android.content.SharedPreferences updSp, final org.json.JSONObject updSt) {
        final org.json.JSONObject uInfo = V95113PcTruth.json(updSp.getString("r2544_260_update_info", "{}"));
        String latestApk = uInfo.optString("apkVersion", "");
        String apkUrl = uInfo.optString("apkUrl", "");
        String pcCur = uInfo.optString("pcRelease", updSt != null ? updSt.optString("version", "R2544.260") : "R2544.260");
        String pcLat = uInfo.optString("latestPcRelease", "");
        String drvUrl = uInfo.optString("driveFolderUrl", "");
        String notes = uInfo.optString("notesTr", "");
        boolean hasNewApk = v95156IsNewerVer(latestApk, BrainHubClient.LOCAL_APK_VERSION);

        StringBuilder msgBuf = new StringBuilder();
        msgBuf.append("Mevcut APK Sürümü: ").append(BrainHubClient.LOCAL_APK_VERSION).append("\n");
        msgBuf.append("Yayındaki Son APK: ").append(latestApk.isEmpty() ? BrainHubClient.LOCAL_APK_VERSION : latestApk);
        if (hasNewApk) msgBuf.append("  (YENİ SÜRÜM HAZIR!)");
        msgBuf.append("\nPC Sürümü: ").append(pcCur);
        if (!pcLat.isEmpty()) msgBuf.append("  →  Kanal: ").append(pcLat);
        if (!notes.isEmpty()) msgBuf.append("\n\nNot: ").append(notes);
        msgBuf.append("\n\nNot: PC güncellemesi bilgisayardaki /kurulum ekranından tek tıkla uygulanır; API anahtarları korunur.");

        android.app.AlertDialog.Builder bld = new android.app.AlertDialog.Builder(this)
            .setTitle("⬆ JEV-Brain & APK Güncelleme Merkezi")
            .setMessage(msgBuf.toString())
            .setNegativeButton("Kapat", null);

        final String openUrl = !apkUrl.isEmpty() ? apkUrl : (!drvUrl.isEmpty() ? drvUrl : "https://github.com/goxel1907/antik-harita-turkiye/releases");
        bld.setPositiveButton(hasNewApk ? "📲 Yeni APK'yı İndir" : "🌐 İndirme Sayfasını Aç", (updDlg, updWhich) -> {
            try {
                startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(openUrl)));
            } catch (Throwable errOpen) {
                android.widget.Toast.makeText(this, "Link açılamadı: " + openUrl, android.widget.Toast.LENGTH_LONG).show();
            }
        });
        bld.setNeutralButton("🔄 Şimdi Denetle", (updDlg2, updWhich2) -> {
            android.widget.Toast.makeText(this, "Son sürüm kontrol ediliyor...", android.widget.Toast.LENGTH_SHORT).show();
            new Thread(() -> {
                final org.json.JSONObject freshInfo = BrainHubClient.checkUpdateManifest(getApplicationContext(), true);
                runOnUiThread(() -> {
                    String fVer = freshInfo != null ? freshInfo.optString("apkVersion", "") : "";
                    boolean fNewer = v95156IsNewerVer(fVer, BrainHubClient.LOCAL_APK_VERSION);
                    android.widget.Toast.makeText(this, fNewer ? ("Yeni APK hazır: " + fVer) : "Uygulama güncel (" + BrainHubClient.LOCAL_APK_VERSION + ")", android.widget.Toast.LENGTH_LONG).show();
                    try { v95153InstallSpartacusCard(); } catch (Throwable ignored) {}
                });
            }).start();
        });
        bld.show();
    }

    private void v95156InstallUpdateBanner(final android.widget.LinearLayout updCard, final android.content.SharedPreferences updSp, final org.json.JSONObject updSt) {
        final org.json.JSONObject uInfo = V95113PcTruth.json(updSp.getString("r2544_260_update_info", "{}"));
        String latestApk = uInfo.optString("apkVersion", "");
        boolean hasNewApk = v95156IsNewerVer(latestApk, BrainHubClient.LOCAL_APK_VERSION);
        boolean hasNewPc = uInfo.optBoolean("pcUpdateAvailable", false);
        if (!hasNewApk && !hasNewPc) return;

        String bannerTxt = hasNewApk
            ? ("⬆ YENİ APK SÜRÜMÜ HAZIR (" + latestApk + ") — İndirmek & Güncellemek için dokunun")
            : ("⬆ PC İÇİN YENİ SÜRÜM HAZIR (" + uInfo.optString("latestPcRelease", "") + ") — Detaylar için dokunun");
        Button btnBanner = button(bannerTxt, android.graphics.Color.rgb(21, 94, 117));
        btnBanner.setOnClickListener(bannerView -> v95156OpenUpdateDialog(updSp, updSt));
        android.widget.LinearLayout.LayoutParams blp = new android.widget.LinearLayout.LayoutParams(-1, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.setMargins(0, dp(6), 0, 0);
        updCard.addView(btnBanner, blp);
    }

    private void v95153InstallSpartacusCard() {'''

main = replace(main, '    private void v95153InstallSpartacusCard() {', main_helpers)
main = replace(
    main,
    '        card.addView(text(subLine, 11f, android.graphics.Color.rgb(148, 163, 184), false));\n',
    '        card.addView(text(subLine, 11f, android.graphics.Color.rgb(148, 163, 184), false));\n'
    '        v95156InstallUpdateBanner(card, sp, st);\n'
)
main = replace(
    main,
    '        Button bSec = button("🧩 BÖLÜM", android.graphics.Color.rgb(40, 52, 70));\n'
    '        bSec.setOnClickListener(v -> v95152SectionsDialog());\n'
    '        row3.addView(bGuide, bw); row3.addView(bChart, bw); row3.addView(bApi, bw); row3.addView(bSec, bw);\n',
    '        Button bSec = button("🧩 BÖLÜM", android.graphics.Color.rgb(40, 52, 70));\n'
    '        bSec.setOnClickListener(v -> v95152SectionsDialog());\n'
    '        Button bUpd = button("⬆ GÜNCELLE", android.graphics.Color.rgb(30, 64, 175));\n'
    '        bUpd.setOnClickListener(updTap -> v95156OpenUpdateDialog(sp, st));\n'
    '        row3.addView(bGuide, bw); row3.addView(bChart, bw); row3.addView(bApi, bw); row3.addView(bSec, bw); row3.addView(bUpd, bw);\n'
)

if '// ' + MARKER not in main:
    main = main.rstrip('\n') + '\n// ' + MARKER + '\n'
if '// ' + MARKER not in client:
    client = client.rstrip('\n') + '\n// ' + MARKER + '\n'

MAIN.write_text(main, encoding='utf-8')
CLIENT.write_text(client, encoding='utf-8')

build = re.sub(r'versionCode\s+(\d+)', lambda x: 'versionCode ' + str(int(x.group(1)) + 1), build, count=1)
build = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.150-r2544.260-auto-update'", build, count=1)
BUILD.write_text(build, encoding='utf-8')
print(MARKER + '_SOURCE_OK')
