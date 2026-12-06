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
        self.assertIn("versionName '9.5.149-r2544.256-spartacus-theater'", self.g)
        self.assertIn('ZIRVE_YORULMA_TUZAGI', self.m)
        self.assertIn('markLagShields', self.m)
        self.assertIn('final String toastMsg = tmpMsg;', self.m)
        self.assertNotIn('String msg;\n                try {\n                    org.json.JSONObject off', self.m)

    def test_no_lambda_variable_shadowing_in_main_or_client(self):
        import re
        kw = {
            'if', 'for', 'while', 'switch', 'catch', 'try', 'return', 'throw', 'new', 'else',
            'case', 'default', 'synchronized', 'super', 'this', 'boolean', 'int', 'long',
            'double', 'float', 'byte', 'short', 'char', 'void', 'final', 'static', 'private',
            'public', 'protected', 'instanceof', 'class', 'extends', 'implements'
        }

        def strip_literals_comments(src):
            out = []
            i, n = 0, len(src)
            lc = bc = ins = inc = esc = False
            while i < n:
                c = src[i]
                nxt = src[i + 1] if i + 1 < n else ''
                if lc:
                    if c == '\n':
                        lc = False
                        out.append('\n')
                    else:
                        out.append(' ')
                elif bc:
                    if c == '*' and nxt == '/':
                        bc = False
                        out.append('  ')
                        i += 1
                    else:
                        out.append('\n' if c == '\n' else ' ')
                elif ins:
                    if esc:
                        esc = False
                        out.append(' ')
                    elif c == '\\':
                        esc = True
                        out.append(' ')
                    elif c == '"':
                        ins = False
                        out.append('"')
                    else:
                        out.append('\n' if c == '\n' else ' ')
                elif inc:
                    if esc:
                        esc = False
                        out.append(' ')
                    elif c == '\\':
                        esc = True
                        out.append(' ')
                    elif c == "'":
                        inc = False
                        out.append("'")
                    else:
                        out.append(' ')
                else:
                    if c == '/' and nxt == '/':
                        lc = True
                        out.append('  ')
                        i += 1
                    elif c == '/' and nxt == '*':
                        bc = True
                        out.append('  ')
                        i += 1
                    elif c == '"':
                        ins = True
                        out.append('"')
                    elif c == "'":
                        inc = True
                        out.append("'")
                    else:
                        out.append(c)
                i += 1
            return ''.join(out)

        decl_re = re.compile(
            r'\b(?:final\s+)?(?:(?:android|org|java|javax|com)(?:\.[A-Za-z_]\w*)+|[A-Z]\w*(?:<[^;{}()]*>)?|(?:int|long|double|float|boolean|byte|short|char))(?:\[\])*\s+([a-zA-Z_]\w*)\s*(?:=|[;,:\)])'
        )
        lam_re = re.compile(r'(?:\(([^()]*)\)|(\b[A-Za-z_]\w*))\s*->')
        meth_re = re.compile(r'\b[A-Za-z_]\w*\s*\(([^()]*)\)\s*(?:throws\s+[\w.,\s]+)?\{')
        anon_re = re.compile(r'\bnew\s+[\w.]+\s*\([^;{}]*\)\s*$')

        for fname, src in [('MainActivity.java', self.m), ('BrainHubClient.java', self.c)]:
            clean = strip_literals_comments(src)
            depth = 0
            scopes = [{}]
            anon_depths = set()
            for ln_idx, line in enumerate(clean.splitlines(), start=1):
                base_depth = (max(anon_depths) + 1) if anon_depths else 2
                if depth == base_depth - 1 and not re.search(r'\b(if|for|while|switch|catch|new)\s*\(', line):
                    mm = meth_re.search(line)
                    if mm and mm.group(1).strip():
                        while len(scopes) <= depth + 1:
                            scopes.append({})
                        for part in mm.group(1).split(','):
                            pname = part.strip().split()[-1] if part.strip() else ''
                            if pname and pname not in kw:
                                scopes[depth + 1][pname] = ln_idx
                for lm in lam_re.finditer(line):
                    d_here = depth
                    for ch in line[:lm.start()]:
                        if ch == '{':
                            d_here += 1
                        elif ch == '}':
                            d_here = max(0, d_here - 1)
                    if d_here >= base_depth:
                        params = (
                            [s.strip().split()[-1] for s in lm.group(1).split(',') if s.strip()]
                            if lm.group(1) is not None else [lm.group(2)]
                        )
                        for p in params:
                            if p and p not in kw:
                                for d in range(base_depth, d_here + 1):
                                    if d < len(scopes) and p in scopes[d]:
                                        self.fail(f'{fname}:{ln_idx} lambda param {p} shadows line {scopes[d][p]}')
                for dm in decl_re.finditer(line):
                    vname = dm.group(1)
                    if vname in kw:
                        continue
                    d_here = depth
                    for ch in line[:dm.start()]:
                        if ch == '{':
                            d_here += 1
                        elif ch == '}':
                            d_here = max(0, d_here - 1)
                    if d_here >= base_depth:
                        for d in range(base_depth, d_here + 1):
                            if d < len(scopes) and vname in scopes[d]:
                                self.fail(f'{fname}:{ln_idx} local var {vname} shadows line {scopes[d][vname]}')
                        before = line[:dm.start()]
                        in_hdr = bool(re.search(r'\b(for|catch|try)\s*\([^)]*$', before))
                        has_brace = '{' in line[dm.start():]
                        if not (in_hdr and not has_brace):
                            target_d = d_here + 1 if in_hdr else d_here
                            while len(scopes) <= target_d:
                                scopes.append({})
                            scopes[target_d][vname] = ln_idx
                for idx_c, ch in enumerate(line):
                    if ch == '{':
                        is_anon = bool(anon_re.search(line[:idx_c]))
                        depth += 1
                        if is_anon:
                            anon_depths.add(depth)
                        while len(scopes) <= depth:
                            scopes.append({})
                    elif ch == '}':
                        if depth < len(scopes):
                            scopes[depth].clear()
                        anon_depths.discard(depth)
                        depth = max(0, depth - 1)


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(SpartacusTheaterApkTests)
    )
    if not result.wasSuccessful():
        raise SystemExit(1)
    print('SPARTACUS_THEATER_APK_SOURCE_TESTS_OK')
