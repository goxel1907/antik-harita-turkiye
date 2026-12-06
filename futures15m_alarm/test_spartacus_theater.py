"""R2544.255 generated Java source checks for SPARTACUS Visual Theater APK 9.5.148.
Source & delimiter verification only (Codemagic gradlew compiles and signs the APK).
"""
from pathlib import Path
import os
import unittest

APP = Path(os.environ.get('JEV_MARGIN_GENERATED_APP', '/tmp/futures15m-build/Futures15mAlarm'))
J = APP / 'app/src/main/java/com/futuresalarm/app'


def check_balanced_delimiters(src, name):
    stack = []
    pairs = {'}': '{', ')': '(', ']': '['}
    i = 0
    n = len(src)
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ''
        if c == '/' and nxt == '/':
            i = src.find('\n', i)
            if i < 0:
                break
        elif c == '/' and nxt == '*':
            end = src.find('*/', i + 2)
            if end < 0:
                raise AssertionError(f'{name}: unclosed block comment')
            i = end + 1
        elif c in ('"', "'"):
            q = c
            i += 1
            while i < n:
                ch = src[i]
                if ch == '\\':
                    i += 2
                    continue
                if ch == q:
                    break
                i += 1
            if i >= n:
                raise AssertionError(f'{name}: unclosed literal {q}')
        elif c in '({[':
            stack.append(c)
        elif c in ')}]':
            if not stack or stack[-1] != pairs[c]:
                raise AssertionError(f'{name}: delimiter mismatch near offset {i} ({c})')
            stack.pop()
        i += 1
    if stack:
        raise AssertionError(f'{name}: unclosed delimiters {stack[-5:]}')


class SpartacusTheaterApkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = (J / 'MainActivity.java').read_text(encoding='utf-8')
        cls.c = (J / 'BrainHubClient.java').read_text(encoding='utf-8')
        cls.g = (APP / 'app/build.gradle').read_text(encoding='utf-8')

    def test_theater_markers_and_pc_only_safety(self):
        self.assertIn('V95155_R2544_255_SPARTACUS_THEATER', self.m)
        self.assertIn('V95155_R2544_255_SPARTACUS_THEATER', self.c)
        self.assertIn('ANDROID_ORDER_INITIATION_DISABLED_PC_ONLY', self.c)
        self.assertNotIn(':8787', self.c)
        self.assertNotIn('post(c, "/live/execute"', self.c)
        self.assertNotIn('post(c, "/live/burst"', self.c)

    def test_client_get_endpoints_and_chart_png(self):
        for needle in [
            'public static JSONObject spartacusFull(Context c)',
            'public static JSONObject realWallet(Context c)',
            'public static void refreshSpartacusRich(Context c)',
            'public static byte[] chartPng(Context c, String symbol, String tf, String mode, boolean spartacusSource)',
            'get(c, "/live/spartacus")',
            'get(c, "/live/real-wallet")',
            '/chart/png?symbol=',
        ]:
            self.assertIn(needle, self.c, needle)

    def test_visual_theater_gears_leverage_rail_and_6_tabs(self):
        for needle in [
            'v95155BuildGearCanvas',
            'v95155GuideDialog',
            'v95155OpenChartDialog',
            'SİSTEM ŞU AN NE YAPIYOR?',
            'KALDIRAÇ',
            '⚡ TOP-3 ARENA',
            '1.KORUMA',
            '3.BAŞABAŞ',
            '4.+%32 KİLİT',
            '5.İZ SÜREN',
            '⚡ ÖZET & TOP-3',
            '🎯 RADAR & GRAFİK',
            '🛡 KALKAN & EV',
            '🤖 AJAN & KURUL',
            '📊 KARNE & BEYİN',
            '📜 İŞLEM & OTOPSİ',
            'commanderScan',
        ]:
            self.assertIn(needle, self.m, needle)

    def test_java_delimiters_and_version_bumped(self):
        check_balanced_delimiters(self.c, 'BrainHubClient.java')
        check_balanced_delimiters(self.m, 'MainActivity.java')
        self.assertIn("versionName '9.5.148-r2544.255-spartacus-theater'", self.g)


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusTheaterApkTests)
    )
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_THEATER_APK_SOURCE_TESTS_OK')
