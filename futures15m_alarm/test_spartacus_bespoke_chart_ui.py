"""R2544.265 generated Java source checks for APK 9.5.152 bespoke SPARTACUS UI & Office callout chart."""
from pathlib import Path
import os
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_spartacus_theater as base_checks

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class SpartacusBespokeChartUiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_version_payload_fix_and_pc_only_safety(self):
        self.assertIn('V95158_R2544_265_SPARTACUS_BESPOKE_CHART_UI', self.m)
        self.assertIn('V95158_R2544_265_SPARTACUS_BESPOKE_CHART_UI', self.c)
        self.assertIn('ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY', self.c)
        self.assertIn('LOCAL_APK_VERSION = "9.5.155"', self.c)
        self.assertIn("versionName '9.5.155-r2544.268-spartacus-bespoke'", self.g)
        self.assertIn('v95158StartAutoSync();', self.m)
        self.assertIn('v95158StopAutoSync();', self.m)
        self.assertIn('v95158AutoSyncRunnable', self.m)
        self.assertIn('3500L', self.m)
        self.assertIn('< 4500L', self.c)
        self.assertIn('try { v95157PurgeLegacyClutter(); } catch (Throwable ignored) {} // V95158', self.m)
        self.assertIn('FONLAMA_SONRASI_BOSALTMA_TUZAGI', self.m)
        self.assertIn('GENIS_MAKAS_TICK_ENGELI', self.m)
        self.assertIn('TERS_TREND_ZAYIF_DONUS', self.m)
        self.assertIn('KARSI_VAKUM_TUZAGI', self.m)
        self.assertIn('8388608', self.c)
        self.assertIn('GZIPInputStream', self.c)
        self.assertIn('compactSpartacusPayload', self.c)
        self.assertIn('/live/spartacus-chart?symbol=', self.c)
        self.assertNotIn(':8787', self.c)
        self.assertNotIn('post(c, "/live/execute"', self.c)
        self.assertNotIn('post(c, "/live/burst"', self.c)

    def test_bespoke_crest_visible_gears_and_office_callout_chart(self):
        self.assertIn('v95158BuildCrestView', self.m)
        self.assertIn('v95158BuildRailCanvas', self.m)
        self.assertIn('v95158BuildInlineChartBox', self.m)
        self.assertIn('v95158CreateOfficeChartCanvas', self.m)
        self.assertIn('dp(104)', self.m)
        self.assertNotIn("Toast.makeText(this, \"🔄 PC'den SPARTACUS & cüzdan verisi çekiliyor...\"", self.m)
        for lbl in ['ÜST LİKİDİTE', 'SATIŞ EMİR BLOĞU', 'BORSA LİKİDASYON', 'ALIM EMİR BLOĞU', 'ALT LİKİDİTE']:
            self.assertIn(lbl, self.c)
        self.assertIn('"HACİM"', self.m)

    def test_java_delimiters_and_no_shadowing(self):
        base_checks.check_balanced_delimiters(self.c, 'BrainHubClient.java')
        base_checks.check_balanced_delimiters(self.m, 'MainActivity.java')
        shadow_test = base_checks.SpartacusTheaterApkTests()
        shadow_test.m = self.m
        shadow_test.c = self.c
        shadow_test.g = self.g
        shadow_test.test_no_lambda_variable_shadowing_in_main_or_client()
        self.assertIsNone(re.search(r'\bdp\s*\(\s*[^)]*(?:\d+\.\d+|\d+[fFdD]\b)', self.m))
        self.assertIsNone(re.search(r'\bdp\s*\(\s*[^)]*(?:\d+\.\d+|\d+[fFdD]\b)', self.c))


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusBespokeChartUiTests)
    )
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_BESPOKE_CHART_UI_APK_SOURCE_TESTS_OK')
