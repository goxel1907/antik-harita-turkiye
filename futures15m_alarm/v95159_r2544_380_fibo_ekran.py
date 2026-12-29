"""R2544.387 APK 9.5.158 (ilk hali R2544.380 / 9.5.156): ana ekran (Fibo + hacim ve Alfa strateji): durum, canli grafik, sonuclar, beyin, ayarlar, baslat/durdur/kapat.
R2544.387 (kullanici 29.12: "apk yi da guncelle"): Alfa strateji ikinci sekme olarak gelir; ayni kapidan gecer, yalniz yol degisir (/live/alfa).

Ekran uygulamanin icindeki sayfadir (assets/fibo_ekran.html), aga cikamaz. Istekler yalniz adi belli islerle BrainHubClient'tan gecer;
erisim anahtari sayfaya verilmez. CANLI baslatma, islem kapatma ve diger stratejileri acma onayini uygulamanin kendi penceresi alir.
Telefon emir gondermez: bilgisayara ne yapacagini soyler, emri bilgisayar gonderir.
R2544.383 (kullanici 25.12: "gereksiz kullanilmayan kart birakma, office ekrani ne ise o"): eski ekran hicbir yoldan acilmaz, eski alarm servisi durur.
Bilgisayari kapat (once robot durur, sonra Windows hazirda bekler) ve ac (yalniz bilgisayarla ayni agda uyandirma sinyali).
"""
from pathlib import Path
import os
import re

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'
MAIN, CLIENT = J / 'MainActivity.java', J / 'BrainHubClient.java'
BUILD, MANIFEST = APP / 'app/build.gradle', APP / 'app/src/main/AndroidManifest.xml'
HTML = Path(__file__).with_name('fibo_ekran.html')
MARKER = 'V95159_R2544_380_FIBO_EKRAN'


def replace(s, old, new):
    n = s.count(old)
    if n != 1:
        raise RuntimeError(f'{MARKER} anchor mismatch ({n}): {old[:120]}')
    return s.replace(old, new, 1)


CLIENT_JAVA = r'''
    // V95159_R2544_380_FIBO_EKRAN: yeni ekranin gecebilecegi TEK kapi. Yol ve alanlar burada sabittir; sayfadan yol, "live" ya da "confirm" gelemez.
    private static final String[] FIBO_SAYI = {"topSayi", "marginQuote", "leverage", "maxPositions", "zararSiniriUsd"};
    private static final String[] FIBO_ANAHTAR = {"test", "long", "hoca", "tek", "fitil"};
    private static final String[] ALFA_ANAHTAR = {"test", "long", "hoca", "kurA", "kurB", "kurC"};
    public static JSONObject fibo(Context c, String is, JSONObject v, boolean onay) throws Exception {
        JSONObject b = new JSONObject();
        final boolean alfa = "alfa".equals(v.optString("hat", ""));
        final String yol = alfa ? "/live/alfa" : "/live/fibo-hacim";
        switch (is) {
            case "durum": return request(c, "GET", yol, null, true);
            case "cuzdan": return request(c, "GET", "/live/real-wallet", null, true);
            case "grafik": {
                String sym = v.optString("sym", ""), id = v.optString("id", "");
                if (!sym.matches("[A-Z0-9]{1,24}USDT")) throw new Exception("coin adı geçersiz");
                return request(c, "GET", yol + "-grafik?sym=" + sym + "&dk=" + (v.optInt("dk", 5) == 15 ? 15 : 5)
                    + (id.isEmpty() ? "" : "&id=" + java.net.URLEncoder.encode(id, "UTF-8")), null, true);
            }
            case "ayar":
                for (String k : FIBO_SAYI) if (v.has(k)) b.put(k, v.getDouble(k));
                for (String k : alfa ? ALFA_ANAHTAR : FIBO_ANAHTAR) if (v.has(k)) b.put(k, v.getBoolean(k));
                if (b.has("tek") && !b.getBoolean("tek") && !onay) throw new Exception("onay gerekli");
                if (alfa && v.has("duzen")) {
                    if (!onay || !v.getString("duzen").matches("[a-zA-Z]{3,8}")) throw new Exception("onay gerekli");
                    b.put("duzen", v.getString("duzen"));
                }
                b.put("source", "APK");
                return request(c, "POST", yol, b, true);
            case "kapat":
                if (!onay) throw new Exception("onay gerekli");
                b.put("kapat", v.getString("id")).put("source", "APK");
                return request(c, "POST", yol, b, true);
            case "canlikapat": return request(c, "POST", yol, b.put("live", false).put("source", "APK"), true); // yalniz kapatir; acik islemler stop ve hedefiyle surer
            case "durdur": return runControl(c, "STOP", false);
            case "pcguc": return request(c, "GET", "/live/pc-guc", null, true);
            case "pckapat": {
                if (!onay) throw new Exception("onay gerekli");
                JSONObject a = runControl(c, "STOP", false);
                if (!a.optBoolean("ok", false)) return a;
                return request(c, "POST", "/live/pc-guc", b.put("is", "KAPAT").put("confirm", "PC_KAPAT").put("source", "APK"), true);
            }
            case "test": {
                JSONObject a = request(c, "POST", yol, b.put("test", true).put("source", "APK"), true);
                if (!a.optBoolean("ok", false)) return a;
                return runControl(c, "LIVE".equals(a.optString("mode")) ? "GO_TEST" : "START_TEST", false);
            }
            case "baslat": {
                if (!onay) throw new Exception("onay gerekli");
                JSONObject a = request(c, "POST", yol, b.put("live", true).put("confirm", "LIVE").put("source", "APK"), true);
                if (!a.optBoolean("ok", false)) return a;
                if ("LIVE".equals(a.optString("mode")) && a.optBoolean("armed", false)) return a; // sistem zaten CANLI: anahtari acmak yeter
                return runControl(c, "GO_LIVE", true);
            }
            default: throw new Exception("bilinmeyen istek");
        }
    }
'''

EKRAN_JAVA = r'''package com.futuresalarm.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// V95159_R2544_380_FIBO_EKRAN: uygulamanin ana ekrani. Sayfa assets icindedir, aga cikamaz, baska adrese gidemez.
// Telefon emir gondermez; baslat, durdur, ayar ve kapat komutlarini bilgisayara iletir. Riskli olanlari burada, uygulamanin kendi penceresinde sorar.
public class FiboActivity extends Activity {
    private WebView web;
    private boolean hazir;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService okuma = Executors.newFixedThreadPool(2), komut = Executors.newSingleThreadExecutor();

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        // Yurutucu her zaman bilgisayardir (eski ekranin R2539 kurali burada da gecerli)
        getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE).edit().putString("v9576_executor_owner", "PC").apply();
        // Eski alarm servisi artik islem acmayan eski stratejileri izliyordu; ekrani kalktigi icin kendisi de durur
        getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE).edit().putBoolean(MonitorService.KEY_ENABLED, false).apply();
        stopService(new Intent(this, MonitorService.class));
        int zemin = Color.rgb(14, 20, 32);
        getWindow().setStatusBarColor(zemin);
        getWindow().setNavigationBarColor(Color.rgb(22, 30, 46));
        web = new WebView(this);
        web.setBackgroundColor(zemin);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) { return true; }
            @Override public void onPageFinished(WebView w, String u) { hazir = true; }
        });
        web.addJavascriptInterface(new Kopru(), "JEV");
        FrameLayout kok = new FrameLayout(this);
        kok.setBackgroundColor(zemin);
        kok.setFitsSystemWindows(true);
        kok.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(kok);
        web.loadUrl("file:///android_asset/fibo_ekran.html");
    }

    @Override protected void onResume() { super.onResume(); if (web != null) { web.onResume(); if (hazir) web.evaluateJavascript("DURAKLAT(false)", null); } }
    @Override protected void onPause() { if (web != null) { if (hazir) web.evaluateJavascript("DURAKLAT(true)", null); web.onPause(); } super.onPause(); }
    @Override protected void onDestroy() { okuma.shutdownNow(); komut.shutdown(); if (web != null) { web.removeJavascriptInterface("JEV"); web.destroy(); web = null; } super.onDestroy(); }
    @Override public void onBackPressed() {
        if (web == null || !hazir) { super.onBackPressed(); return; }
        web.evaluateJavascript("GERI()", x -> { if (!"true".equals(x)) finish(); });
    }

    private final class Kopru {
        @JavascriptInterface public void iste(int no, String is, String veri) { ui.post(() -> karar(no, is == null ? "" : is, veri)); }
    }

    private void karar(int no, String is, String veri) {
        final JSONObject v;
        try { v = new JSONObject(veri == null || veri.isEmpty() ? "{}" : veri); } catch (Exception e) { cevap(no, hata("istek okunamadı")); return; }
        switch (is) {
            case "anahtar": anahtar(no); return;
            case "surum": {
                JSONObject o = tamam();
                try { o.put("apk", BrainHubClient.LOCAL_APK_VERSION); } catch (Exception ignored) {}
                cevap(no, o); return;
            }
            case "baslat": baslat(no, v); return;
            case "pckapat": pcKapat(no, v); return;
            case "pcac": komut.execute(() -> { JSONObject o; try { o = uyandir(); } catch (Throwable e) { o = hata(mesaj(e)); } cevap(no, o); }); return;
            case "canlikapat": calistir(no, is, v, false); return;
            case "kapat": sor(no, v.optString("ad", "Bu") + " işlemi kapatılsın mı?", "Kalan miktar hemen piyasa fiyatından kapatılır. Bekleyen stop ve hedef emirleri silinir.", "Kapat", () -> calistir(no, is, v, true)); return;
            case "ayar":
                if (v.has("tek") && !v.optBoolean("tek", true)) { sor(no, "Diğer stratejiler de işlem açsın mı?", "Şu an yalnız Fibo + hacim ile Alfa işlem açıyor. Açarsan eski stratejiler de kendi ayarlarıyla işlem açabilir; CANLI açıksa gerçek parayla.", "Diğerlerini de çalıştır", () -> calistir(no, is, v, true)); return; }
                if (v.has("duzen")) { sor(no, "Alfa bu hâline geçsin mi?", v.optString("ad") + "\n\nBundan sonraki işlemler böyle açılır, açık işlemler açıldıkları hâlle sürer. TEST ve CANLI’da aynı çalışır. İstediğin an videodaki hâline dönebilirsin.", "Geç", () -> calistir(no, is, v, true)); return; }
                calistir(no, is, v, false); return;
            default: calistir(no, is, v, false);
        }
    }

    // CANLI: onay metnindeki sayilari sayfadan degil, dogrudan bilgisayardan okur
    private static JSONObject hat(String ad) { JSONObject o = new JSONObject(); try { o.put("hat", ad); } catch (Exception ignored) {} return o; }
    private static String karneYaz(JSONObject k) { return k.optInt("n") + " işlem, " + k.optInt("kazanan") + " kazanan, net " + say(k.optDouble("net", 0), 2) + " $" + (k.isNull("enIyiHaric") ? "" : ", en iyi işlem hariç " + say(k.optDouble("enIyiHaric", 0), 2) + " $"); }
    private void baslat(int no, JSONObject v) {
        okuma.execute(() -> {
            try {
                boolean alfa = "alfa".equals(v.optString("hat"));
                String ad = alfa ? "Alfa strateji" : "Fibo + hacim", oteki = alfa ? "Fibo + hacim" : "Alfa strateji";
                JSONObject p = BrainHubClient.fibo(this, "durum", v, false);
                if (!p.has("config")) { cevap(no, denetle(p)); return; }
                JSONObject o = BrainHubClient.fibo(this, "durum", hat(alfa ? "fibo" : "alfa"), false).optJSONObject("config");
                boolean ikisi = o != null && o.optBoolean("live", false);
                JSONObject c = p.getJSONObject("config"), kr = p.getJSONObject("karne");
                double m = c.getDouble("marginQuote"), n = m * c.getDouble("leverage"), z = c.optDouble("zararSiniriUsd", 0);
                int en = c.getInt("maxPositions");
                String metin = "Kazandıracağı kanıtlı mı? HAYIR. " + (alfa ? "TEST’te şimdiye kadar " + karneYaz(kr.getJSONObject("TEST")) + ". Kurmadan önceki 36 günlük deneme: 1.116 işlem, %16 kazanan, net −1.198 $." : "CANLI’da şimdiye kadar " + karneYaz(kr.getJSONObject("LIVE")) + ".")
                    + "\n\nBir işlem: " + say(m, 0) + " $ × " + c.getInt("leverage") + "x = " + say(n, 0) + " $. Aynı anda en çok " + en + " işlem, " + say(m * en, 0) + " $ marj."
                    + "\n\nStop çoğunlukla " + say(n * (alfa ? .01 : .02), 0) + " $ civarı, en kötü " + say(n * .08, 0) + " $ (işlem başına). CANLI zarar sınırı: " + (z > 0 ? say(z, 0) + " $" : "yok") + "."
                    + "\n\n" + (ikisi ? oteki + " da CANLI açık: ikisi birlikte işlem açar, marjları ayrıdır." : oteki + " CANLI’da kapalı: gerçek parayla yalnız " + ad + " işlem açar.")
                    + (alfa || c.optBoolean("tek", true) ? "" : "\n\nDİKKAT: Eski stratejiler de açık; onlar da gerçek parayla işlem açabilir.");
                ui.post(() -> sor(no, ad + " gerçek parayla başlasın mı?", metin, "CANLI başlat", () -> calistir(no, "baslat", v, true)));
            } catch (Throwable e) { cevap(no, hata(mesaj(e))); }
        });
    }

    // Once robot durur, sonra Windows hazirda bekler: acik programlar kapanmaz, acilinca kaldigi yerden gelir
    private void pcKapat(int no, JSONObject v) {
        okuma.execute(() -> {
            try {
                JSONObject p = BrainHubClient.fibo(this, "durum", hat("fibo"), false);
                if (!p.has("config")) { cevap(no, denetle(p)); return; }
                org.json.JSONArray a1 = p.optJSONArray("acik"), a2 = BrainHubClient.fibo(this, "durum", hat("alfa"), false).optJSONArray("acik");
                int n = (a1 == null ? 0 : a1.length()) + (a2 == null ? 0 : a2.length());
                String metin = (n > 0 ? "DİKKAT: " + n + " açık işlem var. Bilgisayar kapalıyken robot onları izleyemez: borsadaki stop ve sıradaki hedef emri kalır, ama 0,786 kapanış stopu ve sonraki hedefler çalışmaz.\n\n" : "Açık işlem yok.\n\n")
                    + "Önce robot durdurulur, sonra bilgisayar hazırda bekler. Açık programlar kapanmaz. Bilgisayarı yeniden açınca CANLI’yı senin başlatman gerekir.\n\nUzaktaysan bilgisayarı bu uygulamadan geri açamazsın; akıllı priz gerekir.";
                ui.post(() -> sor(no, "Bilgisayar kapatılsın mı?", metin, "Kapat", () -> calistir(no, "pckapat", v, true)));
            } catch (Throwable e) { cevap(no, hata(mesaj(e))); }
        });
    }

    // Uyandirma sinyali (magic packet) yalniz telefonun bagli oldugu Wi-Fi agina gider; Tailscale uzerinden kapali bilgisayara ulasilamaz
    private JSONObject uyandir() throws Exception {
        String m = getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE).getString("jev_pc_mac", "");
        if (!m.matches("([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}")) return hata("bilgisayarın ağ kimliği henüz alınmadı; bilgisayar açıkken Ayarlar sayfasını bir kez aç");
        byte[] mac = new byte[6], pk = new byte[102];
        for (int i = 0; i < 6; i++) mac[i] = (byte) Integer.parseInt(m.substring(i * 3, i * 3 + 2), 16);
        java.util.Arrays.fill(pk, 0, 6, (byte) 0xff);
        for (int i = 0; i < 16; i++) System.arraycopy(mac, 0, pk, 6 + i * 6, 6);
        android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        int giden = 0;
        for (android.net.Network ag : cm.getAllNetworks()) {
            android.net.NetworkCapabilities k = cm.getNetworkCapabilities(ag);
            if (k == null || !k.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) || k.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) continue;
            java.util.LinkedHashSet<java.net.InetAddress> hedef = new java.util.LinkedHashSet<>();
            hedef.add(java.net.InetAddress.getByAddress(new byte[]{-1, -1, -1, -1}));
            android.net.LinkProperties lp = cm.getLinkProperties(ag);
            if (lp != null) for (android.net.LinkAddress a : lp.getLinkAddresses()) if (a.getAddress() instanceof java.net.Inet4Address) {
                byte[] y = a.getAddress().getAddress();
                for (int i = a.getPrefixLength(); i < 32; i++) y[i / 8] |= (byte) (1 << (7 - i % 8));
                hedef.add(java.net.InetAddress.getByAddress(y));
            }
            try (java.net.DatagramSocket s = new java.net.DatagramSocket()) {
                ag.bindSocket(s);
                s.setBroadcast(true);
                for (int t = 0; t < 3; t++) for (java.net.InetAddress h : hedef) for (int kapi : new int[]{9, 7}) try { s.send(new java.net.DatagramPacket(pk, pk.length, h, kapi)); giden++; } catch (java.io.IOException ignored) {}
            }
        }
        return giden > 0 ? tamam() : hata("telefon Wi-Fi ağında değil; bu düğme yalnız bilgisayarın bulunduğu yerin ağından çalışır");
    }

    private void sor(int no, String baslik, String metin, String evet, Runnable is) {
        if (isFinishing()) { cevap(no, iptal()); return; }
        new AlertDialog.Builder(this).setTitle(baslik).setMessage(metin).setNegativeButton("Vazgeç", (d, w) -> cevap(no, iptal())).setOnCancelListener(d -> cevap(no, iptal())).setPositiveButton(evet, (d, w) -> is.run()).show();
    }

    private void anahtar(int no) {
        final EditText e = new EditText(this);
        e.setHint("Bilgisayardaki erişim anahtarı");
        e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        FrameLayout k = new FrameLayout(this);
        int p = Math.round(20 * getResources().getDisplayMetrics().density);
        k.setPadding(p, p / 2, p, 0);
        k.addView(e);
        new AlertDialog.Builder(this).setTitle("Bağlantı anahtarı").setMessage((BrainHubClient.configured(this) ? "Bu telefonda kayıtlı bir anahtar var; yenisini yazarsan onun yerine geçer. " : "") + "Anahtar telefonda şifreli saklanır ve yalnız senin bilgisayarına gönderilir.").setView(k)
            .setNegativeButton("Vazgeç", (d, w) -> cevap(no, iptal())).setOnCancelListener(d -> cevap(no, iptal()))
            .setPositiveButton("Kaydet", (d, w) -> {
                String t = e.getText() == null ? "" : e.getText().toString().trim();
                try { if (t.isEmpty()) { cevap(no, iptal()); return; } BrainHubClient.save(this, "", t); cevap(no, tamam()); } catch (Throwable x) { cevap(no, hata(mesaj(x))); }
            }).show();
    }

    private void calistir(int no, String is, JSONObject v, boolean onay) {
        boolean oku = is.equals("durum") || is.equals("cuzdan") || is.equals("grafik") || is.equals("pcguc");
        try { (oku ? okuma : komut).execute(() -> { JSONObject o; try { o = denetle(BrainHubClient.fibo(this, is, v, onay)); if (is.equals("pcguc") && o.optString("mac").length() == 17) getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE).edit().putString("jev_pc_mac", o.optString("mac")).apply(); } catch (Throwable e) { o = hata(mesaj(e)); } cevap(no, o); }); }
        catch (java.util.concurrent.RejectedExecutionException kapandi) { /* ekran kapaniyor */ }
    }

    private void cevap(int no, JSONObject o) {
        final String j = o.toString().replace("\u2028", " ").replace("\u2029", " ");
        ui.post(() -> { if (web != null) web.evaluateJavascript("JEVGELDI(" + no + "," + j + ")", null); });
    }

    private static JSONObject denetle(JSONObject o) { return o.optInt("_httpStatus") == 401 ? hata("bağlantı anahtarı kabul edilmedi") : o; }
    private static String mesaj(Throwable e) {
        String m = e.getMessage() == null ? "" : e.getMessage();
        if (m.contains("token")) return "bağlantı anahtarı yok ya da geçersiz";
        if (m.contains("HTTP 401") || m.contains("HTTP 403")) return "bağlantı anahtarı kabul edilmedi";
        if (e instanceof java.net.UnknownHostException) return "bilgisayarın adresi bulunamadı";
        if (e instanceof java.io.IOException) return "bilgisayara ulaşılamadı";
        return m.isEmpty() ? "bilinmeyen hata" : m;
    }
    private static String say(double x, int n) { return String.format(new Locale("tr", "TR"), "%,." + n + "f", x); }
    private static JSONObject tamam() { JSONObject o = new JSONObject(); try { o.put("ok", true); } catch (Exception ignored) {} return o; }
    private static JSONObject iptal() { JSONObject o = new JSONObject(); try { o.put("ok", false).put("iptal", true); } catch (Exception ignored) {} return o; }
    private static JSONObject hata(String m) { JSONObject o = new JSONObject(); try { o.put("ok", false).put("hata", m); } catch (Exception ignored) {} return o; }
}
'''


def main():
    c = CLIENT.read_text(encoding='utf-8')
    if MARKER in c:
        print(MARKER + ' zaten var')
        return
    c = replace(c, 'LOCAL_APK_VERSION = "9.5.155"', 'LOCAL_APK_VERSION = "9.5.158"')
    c = replace(c, '    public static JSONObject runControl(Context c, String action, boolean liveConfirm) throws Exception {', CLIENT_JAVA.strip('\n') + '\n    public static JSONObject runControl(Context c, String action, boolean liveConfirm) throws Exception {')
    CLIENT.write_text(c, encoding='utf-8', newline='\n')
    (J / 'FiboActivity.java').write_text(EKRAN_JAVA, encoding='utf-8', newline='\n')

    # Simge ayni kalir (MainActivity) ama eski ekran hicbir yoldan acilmaz: simge, bildirim ya da baska yol hep yeni ekrana gider (R2544.383).
    m = MAIN.read_text(encoding='utf-8')
    m = replace(m, '''    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
''', '''    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // V95159_R2544_380_FIBO_EKRAN
        if (true) {
            startActivity(new Intent(this, FiboActivity.class));
            finish();
            return;
        }
''')
    MAIN.write_text(m, encoding='utf-8', newline='\n')

    x = MANIFEST.read_text(encoding='utf-8')
    x = replace(x, '<activity android:name=".AnalysisPackActivity"', '<activity android:name=".FiboActivity" android:exported="false" android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden|density|uiMode" android:windowSoftInputMode="adjustResize" />\n            <activity android:name=".AnalysisPackActivity"')
    MANIFEST.write_text(x, encoding='utf-8', newline='\n')

    h = HTML.read_text(encoding='utf-8')
    for sart in ("default-src 'none'", 'window.JEVGELDI', 'window.DURAKLAT', 'window.GERI', "hat:E.hat"):
        if sart not in h:
            raise RuntimeError(f'{MARKER} sayfada eksik: {sart}')
    if re.search(r'https?://|fetch\(|XMLHttpRequest|WebSocket', h):
        raise RuntimeError(MARKER + ' sayfa aga cikmamali')
    a = APP / 'app/src/main/assets'
    a.mkdir(parents=True, exist_ok=True)
    (a / 'fibo_ekran.html').write_text(h, encoding='utf-8', newline='\n')

    g = BUILD.read_text(encoding='utf-8')
    g = replace(g, 'versionCode 26111211', 'versionCode 26122901')
    g = re.sub(r"versionName\s+'[^']+'", "versionName '9.5.158-r2544.387-alfa-ekran'", g, count=1)
    BUILD.write_text(g, encoding='utf-8', newline='\n')
    print(MARKER + ' OK')


if __name__ == '__main__':
    main()
