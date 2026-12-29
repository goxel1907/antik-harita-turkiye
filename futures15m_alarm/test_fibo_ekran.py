"""R2544.380 yeni ana ekran: guvenlik ve butunluk denetimi (uretilen kaynak uzerinde)."""
from pathlib import Path
import os
import re
import unittest

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class FiboEkran(unittest.TestCase):
    def setUp(self):
        oku = lambda p: p.read_text(encoding='utf-8')
        self.c, self.f, self.m = oku(J / 'BrainHubClient.java'), oku(J / 'FiboActivity.java'), oku(J / 'MainActivity.java')
        self.x, self.g = oku(APP / 'app/src/main/AndroidManifest.xml'), oku(APP / 'app/build.gradle')
        self.h = oku(APP / 'app/src/main/assets/fibo_ekran.html')

    def test_telefon_emir_gondermez(self):
        fibo = self.c[self.c.index('public static JSONObject fibo('):self.c.index('public static JSONObject runControl(')]
        self.assertEqual(sorted(set(re.findall(r'"(/live/[a-z-]+)', fibo))), ['/live/alfa', '/live/fibo-hacim', '/live/pc-guc', '/live/real-wallet'])
        for yasak in ('/live/execute', '/live/burst', '/live/arm'):
            self.assertNotIn(yasak, fibo + self.f + self.h)

    def test_riskli_isler_onaysiz_gecmez(self):
        for is_ in ('kapat', 'baslat', 'pckapat'):
            self.assertRegex(self.c, r'case "%s":( \{)?\s+if \(!onay\) throw' % is_)
        self.assertIn('b.has("tek") && !b.getBoolean("tek") && !onay', self.c)
        self.assertNotIn('"live"', self.c[self.c.index('FIBO_ANAHTAR = {'):self.c.index('public static JSONObject fibo(')])
        # "live" yalniz iki yerde yazilir: onayli baslat (true) ve kapatma (false)
        fibo = self.c[self.c.index('public static JSONObject fibo('):self.c.index('public static JSONObject runControl(')]
        self.assertEqual(re.findall(r'put\("live", (\w+)\)', fibo), ['false', 'true'])
        self.assertIn('if (!onay || !v.getString("duzen")', fibo)
        self.assertNotIn("confirm:'LIVE'", self.h)
        self.assertIn('Kazandıracağı kanıtlı mı? HAYIR', self.f)
        self.assertEqual(self.f.count('v, true)'), 5)

    def test_sayfa_aga_cikamaz_anahtari_gormez(self):
        self.assertIn("default-src 'none'", self.h)
        self.assertIsNone(re.search(r'https?://|fetch\(|XMLHttpRequest|WebSocket|localStorage', self.h))
        self.assertIn('s.setBlockNetworkLoads(true)', self.f)
        self.assertIn('shouldOverrideUrlLoading(WebView w, WebResourceRequest r) { return true; }', self.f)
        self.assertNotIn('token(', self.f)

    def test_eski_ekran_kalmadi_office_bolumleri_var(self):
        bas = self.m[self.m.index('// V95159_R2544_380_FIBO_EKRAN'):][:260]
        self.assertRegex(bas, r'if \(true\) \{\s+startActivity\(new Intent\(this, FiboActivity\.class\)\);\s+finish\(\);\s+return;')
        self.assertNotIn('MainActivity.class', self.f)
        self.assertNotIn('Eski ekran', self.h)
        self.assertIn('KEY_ENABLED, false', self.f)
        for var in ('Fitil emirleri', "an('fitil'", 'o.fitil||[]', 'marginQuote', 'zararSiniriUsd', 'data-kapat', 'pckapat', 'pcac'):
            self.assertIn(var, self.h)

    def test_alfa_telefonda(self):
        for var in ('Alfa strateji', 'data-hat="', "hat:E.hat", "an('kur'+k", 'data-duzen', 'svgAlfa', 'Stratejiyi geliştirme', 'canlikapat'):
            self.assertIn(var, self.h)
        self.assertIn('/live/alfa', self.c)
        self.assertIn('ikisi birlikte işlem açar', self.f)
        self.assertIn('"alfa").optJSONArray("acik")'.replace('"alfa")', 'hat("alfa"), false)'), self.f)

    def test_bilgisayar_kapanmadan_once_robot_durur(self):
        k = self.c[self.c.index('case "pckapat"'):]
        self.assertLess(k.index('"STOP"'), k.index('/live/pc-guc'))
        self.assertIn('Uzaktaysan bilgisayarı bu uygulamadan geri açamazsın', self.f)

    def test_acilis_ve_surum(self):
        self.assertIn('android:name=".FiboActivity" android:exported="false"', self.x)
        self.assertIn('startActivity(new Intent(this, FiboActivity.class));', self.m)
        self.assertIn('LOCAL_APK_VERSION = "9.5.158"', self.c)
        self.assertIn("versionName '9.5.158-r2544.387-alfa-ekran'", self.g)
        self.assertGreater(int(re.search(r'versionCode (\d+)', self.g)[1]), 26111211)


if __name__ == '__main__':
    unittest.main()
