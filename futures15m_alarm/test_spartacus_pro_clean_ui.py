"""R2544.264 generated Java source checks for APK 9.5.151 clean SPARTACUS Pro terminal."""
from pathlib import Path
import os
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_spartacus_theater as base_checks

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class SpartacusProCleanUiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.a = (J / 'TradeAgentActivity.java').read_text(encoding='utf-8') if (J / 'TradeAgentActivity.java').exists() else ''
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_markers_version_and_pc_only_invariants(self):
        self.assertIn('V95157_R2544_264_SPARTACUS_PRO_CLEAN_UI', self.m)
        self.assertIn('V95157_R2544_264_SPARTACUS_PRO_CLEAN_UI', self.c)
        self.assertIn('ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY', self.c)
        self.assertIn('LOCAL_APK_VERSION = "9.5.151"', self.c)
        self.assertIn("versionName '9.5.151-r2544.264-spartacus-pro'", self.g)
        self.assertNotIn(':8787', self.c)
        self.assertNotIn('post(c, "/live/execute"', self.c)
        self.assertNotIn('post(c, "/live/burst"', self.c)

    def test_legacy_clutter_purge_and_unclipped_controls(self):
        self.assertIn('v95157PurgeLegacyClutter()', self.m)
        self.assertIn('v9527TopDashboard.setVisibility(android.view.View.GONE)', self.m)
        self.assertIn('"v9568_trade_agent".equals(tagStr)', self.m)
        self.assertIn('"v9545_top_overlay".equals(tagStr)', self.m)
        self.assertIn('!"v95153_spartacus_card".equals', self.m)
        self.assertIn('private Button v95157Btn(', self.m)
        self.assertIn('btn.setSingleLine(true)', self.m)
        self.assertIn('btn.setMinWidth(0)', self.m)
        self.assertIn('v95157OpenApiAndToolsDialog(sp)', self.m)
        self.assertIn('GUN_KAPANISI_GECIS_KALKANI', self.m)
        self.assertIn('FONLAMA_KESINTI_KALKANI', self.m)
        if self.a:
            self.assertNotIn('9Router kontrol ediliyor', self.a)
            self.assertIn('SPARTACUS', self.a)

    def test_java_delimiters_and_no_shadowing(self):
        base_checks.check_balanced_delimiters(self.c, 'BrainHubClient.java')
        base_checks.check_balanced_delimiters(self.m, 'MainActivity.java')
        if self.a:
            base_checks.check_balanced_delimiters(self.a, 'TradeAgentActivity.java')
        shadow_test = base_checks.SpartacusTheaterApkTests()
        shadow_test.m = self.m
        shadow_test.c = self.c
        shadow_test.g = self.g
        shadow_test.test_no_lambda_variable_shadowing_in_main_or_client()


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusProCleanUiTests)
    )
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_PRO_CLEAN_UI_APK_SOURCE_TESTS_OK')
