"""R2544.218 generated Java source checks for SPARTACUS top card in APK 9.5.146.
Source verification only (not Android APK compilation or phone run).
"""
from pathlib import Path
import os, unittest

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


class SpartacusApkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_hooked_before_position_card_at_top(self):
        i_sp = self.m.index('V95153_R2544_218_SPARTACUS')
        i_pos = self.m.index('V95146_R2544_147_POZ_KART')
        self.assertLess(i_sp, i_pos, 'SPARTACUS card MUST be installed BEFORE position card')
        self.assertIn('root.addView(card, 0, lp);', self.m)
        self.assertIn('{"v95153_spartacus_card", "⚔️ SPARTACUS Stratejisi (Ana Beyin)", "1"}', self.m)

    def test_client_stores_spartacus_and_posts_only_settings_no_orders(self):
        self.assertIn('r2544_218_spartacus', self.c)
        self.assertIn('public static JSONObject setSpartacus(Context c, JSONObject body)', self.c)
        self.assertIn('return post(c, "/live/spartacus", body, true);', self.c)
        self.assertNotIn('post(c, "/live/execute"', self.c)

    def test_live_toggle_has_explicit_real_money_confirm_dialog(self):
        self.assertIn('SPARTACUS CANLI (GERÇEK PARA)', self.m)
        self.assertIn('AÇ - GERÇEK PARA', self.m)
        self.assertIn('Telefon emir atmaz', self.m)

    def test_card_shows_gears_open_stats_decisions_autopsies_and_config(self):
        for needle in ['SPARTACUS STRATEJİSİ', '8 ÇARK CANLI DURUMU', 'AÇIK SPARTACUS POZİSYONLARI',
                       'DÜRÜSTLÜK KARNELERİ', 'SON KARARLAR', 'SON BEYİN OTOPSİLERİ',
                       'v95153ConfigDialog', 'SMART_LIMIT', 'longEnabled', 'shortEnabled']:
            self.assertIn(needle, self.m, needle)

    def test_version_bumped(self):
        self.assertIn("versionName '9.5.146-r2544.218-spartacus'", self.g)


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusApkTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_APK_SOURCE_TESTS_5_OK')
