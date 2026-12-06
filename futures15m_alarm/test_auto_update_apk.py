"""R2544.260 generated Java source checks for APK 9.5.150 auto-update receiver."""
from pathlib import Path
import os
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_spartacus_theater as base_checks

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class AutoUpdateApkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_auto_update_markers_and_pc_only_safety(self):
        self.assertIn('V95156_R2544_260_AUTO_UPDATE', self.m)
        self.assertIn('V95156_R2544_260_AUTO_UPDATE', self.c)
        self.assertIn('ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY', self.c)
        self.assertNotIn(':8787', self.c)
        self.assertNotIn('post(c, "/live/execute"', self.c)
        self.assertNotIn('post(c, "/live/burst"', self.c)

    def test_update_manifest_checker_and_ui_present(self):
        self.assertIn('LOCAL_APK_VERSION = "9.5.150"', self.c)
        self.assertIn('PUBLIC_UPDATE_MANIFEST_URL', self.c)
        self.assertIn('checkUpdateManifest(Context c, boolean force)', self.c)
        self.assertIn('/setup/update-status', self.c)
        self.assertIn('v95156IsNewerVer', self.m)
        self.assertIn('v95156OpenUpdateDialog', self.m)
        self.assertIn('v95156InstallUpdateBanner', self.m)
        self.assertIn("versionName '9.5.150-r2544.260-auto-update'", self.g)

    def test_java_delimiters_and_no_shadowing(self):
        base_checks.check_balanced_delimiters(self.c, 'BrainHubClient.java')
        base_checks.check_balanced_delimiters(self.m, 'MainActivity.java')
        shadow_test = base_checks.SpartacusTheaterApkTests()
        shadow_test.m = self.m
        shadow_test.c = self.c
        shadow_test.g = self.g
        shadow_test.test_no_lambda_variable_shadowing_in_main_or_client()


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(AutoUpdateApkTests)
    )
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('AUTO_UPDATE_APK_SOURCE_TESTS_OK')
