"""R2544.219 generated Java source checks for SPARTACUS Studio APK 9.5.147."""
from pathlib import Path
import os, unittest

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class SpartacusStudioApkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_studio_marker_and_sections_clean_defaults(self):
        self.assertIn('V95154_R2544_219_SPARTACUS_STUDIO', self.m)
        self.assertIn('{"v95153_spartacus_card", "⚔️ SPARTACUS Stratejisi (Ana Beyin)", "1"}', self.m)
        self.assertIn('{"v95149_kesif_card", "KEŞİF-SÖZ / beyin", "0"}', self.m)
        self.assertIn('{"v95127_desk_card", "Pozisyon masası", "0"}', self.m)

    def test_full_user_sizing_freedom_labels(self):
        self.assertIn('Marj (USDT, 1-100000):', self.m)
        self.assertIn('Kaldıraç (1-50x):', self.m)
        self.assertIn('En çok eşzamanlı pozisyon (1-20):', self.m)

    def test_jev_commander_human_chart_radar_committee_agents_present(self):
        for needle in ['JEV KOMUTANI', 'İNSAN GÖZÜ GRAFİK OKUMA', 'TOP 6 YÜKSELEN + TOP 1-2-3 ADAY RADARI',
                       'ÜCRETSİZ MODEL MASASI', 'AJANLAR & OFİS ÇALIŞANLARI']:
            self.assertIn(needle, self.m, needle)

    def test_no_phone_order_execution_and_version_bumped(self):
        self.assertNotIn('post(c, "/live/execute"', self.c)
        self.assertIn("versionName '9.5.147-r2544.219-spartacus-studio'", self.g)


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusStudioApkTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_STUDIO_APK_SOURCE_TESTS_4_OK')
