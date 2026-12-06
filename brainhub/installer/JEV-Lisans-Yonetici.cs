using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace JevAdminLicenseManager
{
    public class ControllerRecord
    {
        public string pcName { get; set; }
        public string hwid { get; set; }
        public string authorizedAtUtc { get; set; }
    }

    public class CustomerLicenseRecord
    {
        public string lid { get; set; }
        public string customer { get; set; }
        public string hwid { get; set; }
        public string plan { get; set; }
        public string tier { get; set; }
        public long createdAtMs { get; set; }
        public long expiresAtMs { get; set; }
        public bool revoked { get; set; }
        public string remoteUrl { get; set; }
        public string lastToken { get; set; }
    }

    public class PublicJwk
    {
        public string kty { get; set; }
        public string alg { get; set; }
        public string kid { get; set; }
        public string n { get; set; }
        public string e { get; set; }
    }

    public class AdminVaultData
    {
        public int v { get; set; }
        public string kid { get; set; }
        public string privateXml { get; set; }
        public PublicJwk pubJwk { get; set; }
        public List<ControllerRecord> authorizedControllers { get; set; }
        public List<CustomerLicenseRecord> customers { get; set; }
    }

    public class VaultEnvelope
    {
        public int v { get; set; }
        public bool setupPending { get; set; }
        public string kid { get; set; }
        public string saltB64 { get; set; }
        public string ivB64 { get; set; }
        public string cipherB64 { get; set; }
        public string hmacB64 { get; set; }
    }

    public static class CryptoUtil
    {
        private const string BOOTSTRAP_PASSPHRASE = "JEV-BOOTSTRAP-UNINITIALIZED-VAULT-V1";
        private static readonly Regex PlaceholderRe = new Regex(
            @"^(?:TO BE FILLED BY O\.?E\.?M\.?|DEFAULT STRING|SYSTEM SERIAL NUMBER|SYSTEM PRODUCT NAME|NOT APPLICABLE|NOT SPECIFIED|UNKNOWN|NONE|N/?A|EMPTY|0+|-+|F+|[0-]+|[F-]+)$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        public static string CleanHwPart(string v)
        {
            string s = (v ?? "").Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(s) || PlaceholderRe.IsMatch(s)) return "";
            if (Regex.IsMatch(s, @"^0{8}(?:-0{4}){3}-0{12}$") || Regex.IsMatch(s, @"^F{8}(?:-F{4}){3}-F{12}$")) return "";
            return s;
        }

        public static string ComputeHardwareId()
        {
            string machineGuid = "";
            try
            {
                using (var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                using (var key = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
                {
                    if (key != null) machineGuid = Convert.ToString(key.GetValue("MachineGuid") ?? "");
                }
            }
            catch { }

            string csUuid = "";
            string biosSerial = "";
            try
            {
                using (var s1 = new ManagementObjectSearcher("SELECT UUID FROM Win32_ComputerSystemProduct"))
                {
                    foreach (ManagementObject mo in s1.Get())
                    {
                        csUuid = Convert.ToString(mo["UUID"] ?? "");
                        break;
                    }
                }
            }
            catch { }
            try
            {
                using (var s2 = new ManagementObjectSearcher("SELECT SerialNumber FROM Win32_BIOS"))
                {
                    foreach (ManagementObject mo in s2.Get())
                    {
                        biosSerial = Convert.ToString(mo["SerialNumber"] ?? "");
                        break;
                    }
                }
            }
            catch { }

            string g = CleanHwPart(machineGuid);
            string u = CleanHwPart(csUuid);
            string b = CleanHwPart(biosSerial);
            string material = (!string.IsNullOrEmpty(g) || !string.IsNullOrEmpty(u) || !string.IsNullOrEmpty(b))
                ? "JEV-HWID-V1|" + g + "|" + u + "|" + b
                : "JEV-HWID-FALLBACK-V1|" + Environment.MachineName.ToUpperInvariant() + "|win32|" + (Environment.Is64BitOperatingSystem ? "x64" : "ia32");
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(material));
                string hex = BitConverter.ToString(hash).Replace("-", "").ToUpperInvariant();
                return "JEV-" + hex.Substring(0, 4) + "-" + hex.Substring(4, 4) + "-" + hex.Substring(8, 4);
            }
        }

        public static string Base64UrlEncode(byte[] bytes)
        {
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        private static byte[] StripLeadingZeros(byte[] bytes)
        {
            int idx = 0;
            while (idx < bytes.Length - 1 && bytes[idx] == 0) idx++;
            if (idx == 0) return bytes;
            byte[] res = new byte[bytes.Length - idx];
            Buffer.BlockCopy(bytes, idx, res, 0, res.Length);
            return res;
        }

        public static void CreateRsaVault(out AdminVaultData vault)
        {
            using (var rsa = new RSACryptoServiceProvider(2048))
            {
                rsa.PersistKeyInCsp = false;
                var pubParams = rsa.ExportParameters(false);
                string kid = "jev-key-" + DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N").Substring(0, 6);
                vault = new AdminVaultData
                {
                    v = 1,
                    kid = kid,
                    privateXml = rsa.ToXmlString(true),
                    pubJwk = new PublicJwk
                    {
                        kty = "RSA",
                        alg = "RS256",
                        kid = kid,
                        n = Base64UrlEncode(StripLeadingZeros(pubParams.Modulus)),
                        e = Base64UrlEncode(StripLeadingZeros(pubParams.Exponent))
                    },
                    authorizedControllers = new List<ControllerRecord>(),
                    customers = new List<CustomerLicenseRecord>()
                };
            }
        }

        public static string SignPayload(string privateXml, object payloadObj, string prefix = "JEV1")
        {
            var js = new JavaScriptSerializer { MaxJsonLength = 1048576 };
            string json = js.Serialize(payloadObj);
            string payloadB64Url = Base64UrlEncode(Encoding.UTF8.GetBytes(json));
            using (var rsa = new RSACryptoServiceProvider())
            {
                rsa.PersistKeyInCsp = false;
                rsa.FromXmlString(privateXml);
                byte[] sig = rsa.SignData(Encoding.UTF8.GetBytes(payloadB64Url), CryptoConfig.MapNameToOID("SHA256"));
                if (string.IsNullOrEmpty(prefix)) return payloadB64Url + "." + Base64UrlEncode(sig);
                return prefix + "." + payloadB64Url + "." + Base64UrlEncode(sig);
            }
        }

        public static Dictionary<string, object> BuildSignedManifest(AdminVaultData vault)
        {
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var revokedHwids = new List<string>();
            var revokedLids = new List<string>();
            var overridesByHwid = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            foreach (var c in vault.customers ?? new List<CustomerLicenseRecord>())
            {
                string h = (c.hwid ?? "").Trim().ToUpperInvariant();
                if (c.revoked)
                {
                    if (!string.IsNullOrEmpty(h) && !revokedHwids.Contains(h)) revokedHwids.Add(h);
                    if (!string.IsNullOrEmpty(c.lid) && !revokedLids.Contains(c.lid)) revokedLids.Add(c.lid);
                }
                if (!string.IsNullOrEmpty(h))
                {
                    overridesByHwid[h] = new
                    {
                        exp = c.expiresAtMs,
                        suspended = c.revoked,
                        note = c.customer ?? ""
                    };
                }
            }
            var manifestPayload = new
            {
                issuedAtMs = nowMs,
                revokedHwids = revokedHwids,
                revokedLicenseIds = revokedLids,
                overridesByHwid = overridesByHwid
            };
            string sigPair = SignPayload(vault.privateXml, manifestPayload, "");
            int dot = sigPair.IndexOf('.');
            return new Dictionary<string, object>
            {
                { "v", 1 },
                { "kid", vault.kid },
                { "iat", nowMs },
                { "payloadB64Url", sigPair.Substring(0, dot) },
                { "sigB64Url", sigPair.Substring(dot + 1) }
            };
        }

        public static string ComputeSha256Hex(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(fs);
                return BitConverter.ToString(hash).Replace("-", "").ToUpperInvariant();
            }
        }

        public static Dictionary<string, object> BuildSignedUpdateManifest(
            AdminVaultData vault,
            string pcRelease,
            string officeVersion,
            string pcSha256,
            long pcSizeBytes,
            string pcUpdateUrl,
            string pcSetupExeUrl,
            string apkVersion,
            string apkSha256,
            string apkUrl,
            string driveFolderUrl,
            string notesTr)
        {
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var payload = new
            {
                v = 1,
                kid = vault.kid ?? "",
                issuedAtMs = nowMs,
                pcRelease = (pcRelease ?? "").Trim(),
                officeVersion = (officeVersion ?? "").Trim(),
                pcSha256 = (pcSha256 ?? "").Trim().ToUpperInvariant(),
                pcSizeBytes = pcSizeBytes,
                pcUpdateUrl = (pcUpdateUrl ?? "").Trim(),
                pcSetupExeUrl = (pcSetupExeUrl ?? "").Trim(),
                apkVersion = (apkVersion ?? "").Trim(),
                apkSha256 = (apkSha256 ?? "").Trim().ToUpperInvariant(),
                apkUrl = (apkUrl ?? "").Trim(),
                driveFolderUrl = (driveFolderUrl ?? "").Trim(),
                notesTr = (notesTr ?? "").Trim()
            };
            string sigPair = SignPayload(vault.privateXml, payload, "");
            int dot = sigPair.IndexOf('.');
            return new Dictionary<string, object>
            {
                { "v", 1 },
                { "kid", vault.kid ?? "" },
                { "issuedAtMs", nowMs },
                { "pcRelease", payload.pcRelease },
                { "officeVersion", payload.officeVersion },
                { "pcSha256", payload.pcSha256 },
                { "pcSizeBytes", pcSizeBytes },
                { "pcUpdateUrl", payload.pcUpdateUrl },
                { "pcSetupExeUrl", payload.pcSetupExeUrl },
                { "apkVersion", payload.apkVersion },
                { "apkSha256", payload.apkSha256 },
                { "apkUrl", payload.apkUrl },
                { "driveFolderUrl", payload.driveFolderUrl },
                { "notesTr", payload.notesTr },
                { "payloadB64Url", sigPair.Substring(0, dot) },
                { "sigB64Url", sigPair.Substring(dot + 1) }
            };
        }

        public static void SaveEncryptedVault(string path, AdminVaultData vault, string passphrase, bool setupPending)
        {
            string pass = setupPending ? BOOTSTRAP_PASSPHRASE : passphrase;
            if (string.IsNullOrEmpty(pass) || pass.Length < 8)
                throw new InvalidOperationException("Ana sifre en az 8 karakter olmalidir.");

            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            if (File.Exists(path) && !setupPending && !string.IsNullOrEmpty(dir))
            {
                string backupDir = Path.Combine(dir, "kasa-yedekleri");
                Directory.CreateDirectory(backupDir);
                string bakPath = Path.Combine(backupDir, "JEV-Admin-Kasa-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmssfff") + ".bak.jevvault");
                File.Copy(path, bakPath, true);
                var existing = new DirectoryInfo(backupDir).GetFiles("*.bak.jevvault").OrderByDescending(f => f.CreationTimeUtc).Skip(20).ToList();
                foreach (var old in existing) { try { old.Delete(); } catch { } }
            }

            var js = new JavaScriptSerializer { MaxJsonLength = 8388608 };
            byte[] plainBytes = Encoding.UTF8.GetBytes(js.Serialize(vault));
            byte[] salt = new byte[16];
            byte[] iv = new byte[16];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(salt);
                rng.GetBytes(iv);
            }
            byte[] keyMat;
            using (var kdf = new Rfc2898DeriveBytes(pass, salt, 120000))
            {
                keyMat = kdf.GetBytes(64);
            }
            byte[] encKey = new byte[32];
            byte[] macKey = new byte[32];
            Buffer.BlockCopy(keyMat, 0, encKey, 0, 32);
            Buffer.BlockCopy(keyMat, 32, macKey, 0, 32);

            byte[] cipherBytes;
            using (var aes = Aes.Create())
            {
                aes.KeySize = 256;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = encKey;
                aes.IV = iv;
                using (var enc = aes.CreateEncryptor())
                {
                    cipherBytes = enc.TransformFinalBlock(plainBytes, 0, plainBytes.Length);
                }
            }

            byte[] hmacInput = new byte[salt.Length + iv.Length + cipherBytes.Length];
            Buffer.BlockCopy(salt, 0, hmacInput, 0, salt.Length);
            Buffer.BlockCopy(iv, 0, hmacInput, salt.Length, iv.Length);
            Buffer.BlockCopy(cipherBytes, 0, hmacInput, salt.Length + iv.Length, cipherBytes.Length);
            byte[] hmac;
            using (var h = new HMACSHA256(macKey))
            {
                hmac = h.ComputeHash(hmacInput);
            }

            var env = new VaultEnvelope
            {
                v = 1,
                setupPending = setupPending,
                kid = vault.kid,
                saltB64 = Convert.ToBase64String(salt),
                ivB64 = Convert.ToBase64String(iv),
                cipherB64 = Convert.ToBase64String(cipherBytes),
                hmacB64 = Convert.ToBase64String(hmac)
            };
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, js.Serialize(env), new UTF8Encoding(false));
            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
        }

        public static VaultEnvelope ReadVaultEnvelope(string path)
        {
            var js = new JavaScriptSerializer { MaxJsonLength = 8388608 };
            return js.Deserialize<VaultEnvelope>(File.ReadAllText(path, Encoding.UTF8));
        }

        public static AdminVaultData OpenEncryptedVault(string path, string passphrase)
        {
            var env = ReadVaultEnvelope(path);
            string pass = env.setupPending ? BOOTSTRAP_PASSPHRASE : (passphrase ?? "");
            byte[] salt = Convert.FromBase64String(env.saltB64);
            byte[] iv = Convert.FromBase64String(env.ivB64);
            byte[] cipherBytes = Convert.FromBase64String(env.cipherB64);
            byte[] expectedHmac = Convert.FromBase64String(env.hmacB64);

            byte[] keyMat;
            using (var kdf = new Rfc2898DeriveBytes(pass, salt, 120000))
            {
                keyMat = kdf.GetBytes(64);
            }
            byte[] encKey = new byte[32];
            byte[] macKey = new byte[32];
            Buffer.BlockCopy(keyMat, 0, encKey, 0, 32);
            Buffer.BlockCopy(keyMat, 32, macKey, 0, 32);

            byte[] hmacInput = new byte[salt.Length + iv.Length + cipherBytes.Length];
            Buffer.BlockCopy(salt, 0, hmacInput, 0, salt.Length);
            Buffer.BlockCopy(iv, 0, hmacInput, salt.Length, iv.Length);
            Buffer.BlockCopy(cipherBytes, 0, hmacInput, salt.Length + iv.Length, cipherBytes.Length);
            byte[] actualHmac;
            using (var h = new HMACSHA256(macKey))
            {
                actualHmac = h.ComputeHash(hmacInput);
            }
            if (actualHmac.Length != expectedHmac.Length) throw new CryptographicException("HATALI_ANA_SIFRE");
            int diff = 0;
            for (int i = 0; i < actualHmac.Length; i++) diff |= actualHmac[i] ^ expectedHmac[i];
            if (diff != 0) throw new CryptographicException("HATALI_ANA_SIFRE");

            using (var aes = Aes.Create())
            {
                aes.KeySize = 256;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = encKey;
                aes.IV = iv;
                using (var dec = aes.CreateDecryptor())
                {
                    byte[] plain = dec.TransformFinalBlock(cipherBytes, 0, cipherBytes.Length);
                    var js = new JavaScriptSerializer { MaxJsonLength = 8388608 };
                    var vault = js.Deserialize<AdminVaultData>(Encoding.UTF8.GetString(plain));
                    if (vault.authorizedControllers == null) vault.authorizedControllers = new List<ControllerRecord>();
                    if (vault.customers == null) vault.customers = new List<CustomerLicenseRecord>();
                    return vault;
                }
            }
        }
    }

    public class UnlockForm : Form
    {
        public AdminVaultData UnlockedVault { get; private set; }
        public string ActivePassphrase { get; private set; }

        private readonly string _vaultPath;
        private readonly string _localHwid;
        private readonly VaultEnvelope _env;
        private TextBox _pass1;
        private TextBox _pass2;
        private CheckBox _chkAuthorize;
        private Label _lblStatus;

        public UnlockForm(string vaultPath, string localHwid)
        {
            _vaultPath = vaultPath;
            _localHwid = localHwid;
            _env = CryptoUtil.ReadVaultEnvelope(vaultPath);

            Text = "JEV-Brain Yonetici Kasa Girisi";
            Width = 540;
            Height = _env.setupPending ? 380 : 330;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(18, 22, 30);
            ForeColor = Color.FromArgb(240, 242, 247);
            Font = new Font("Segoe UI", 9.5f);

            var lblTitle = new Label
            {
                Left = 20, Top = 16, Width = 490, Height = 26,
                Font = new Font("Segoe UI", 12f, FontStyle.Bold),
                Text = _env.setupPending ? "Ilk Kurulum: Ana Sifre ve Kontrol PC Belirle" : "Admin Kasasini Ac (Google Drive Tasinabilir)"
            };
            var lblPc = new Label
            {
                Left = 20, Top = 48, Width = 490, Height = 36,
                ForeColor = Color.FromArgb(140, 185, 255),
                Text = "Bu Bilgisayar: " + Environment.MachineName + "\r\nCihaz Kodu (HWID): " + _localHwid
            };
            Controls.Add(lblTitle);
            Controls.Add(lblPc);

            int y = 96;
            Controls.Add(new Label { Left = 20, Top = y, Width = 490, Height = 20, Text = _env.setupPending ? "Yeni Yonetici Ana Sifresi belirleyin (en az 8 karakter):" : "Yonetici Ana Sifrenizi girin:" });
            y += 22;
            _pass1 = new TextBox { Left = 20, Top = y, Width = 480, UseSystemPasswordChar = true, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            Controls.Add(_pass1);
            y += 32;

            if (_env.setupPending)
            {
                Controls.Add(new Label { Left = 20, Top = y, Width = 490, Height = 20, Text = "Ana Sifreyi tekrar yazin:" });
                y += 22;
                _pass2 = new TextBox { Left = 20, Top = y, Width = 480, UseSystemPasswordChar = true, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
                Controls.Add(_pass2);
                y += 34;
            }

            _chkAuthorize = new CheckBox
            {
                Left = 20, Top = y, Width = 480, Height = 24,
                Checked = _env.setupPending,
                Text = _env.setupPending ? "Bu bilgisayari ilk Yetkili Kontrol Merkezi olarak kaydet" : "Bu bilgisayari Yetkili Kontrol Merkezi listesine ekle (Ev/Yeni PC)"
            };
            Controls.Add(_chkAuthorize);
            y += 34;

            var btnOpen = new Button
            {
                Left = 20, Top = y, Width = 200, Height = 34,
                BackColor = Color.FromArgb(46, 128, 226), ForeColor = Color.White, FlatStyle = FlatStyle.Flat,
                Text = _env.setupPending ? "Sifreyi Kaydet ve Ac" : "Kasayi Ac"
            };
            btnOpen.Click += OnUnlockClick;
            Controls.Add(btnOpen);
            AcceptButton = btnOpen;

            _lblStatus = new Label { Left = 20, Top = y + 42, Width = 490, Height = 40, ForeColor = Color.FromArgb(255, 130, 130), Text = "" };
            Controls.Add(_lblStatus);
        }

        private void OnUnlockClick(object sender, EventArgs e)
        {
            string p1 = _pass1.Text ?? "";
            if (_env.setupPending)
            {
                if (p1.Length < 8) { _lblStatus.Text = "Ana sifre en az 8 karakter olmalidir."; return; }
                if (p1 != (_pass2.Text ?? "")) { _lblStatus.Text = "Sifreler eslesmiyor."; return; }
                try
                {
                    var vault = CryptoUtil.OpenEncryptedVault(_vaultPath, "");
                    vault.authorizedControllers.Add(new ControllerRecord
                    {
                        pcName = Environment.MachineName,
                        hwid = _localHwid,
                        authorizedAtUtc = DateTime.UtcNow.ToString("o")
                    });
                    CryptoUtil.SaveEncryptedVault(_vaultPath, vault, p1, false);
                    UnlockedVault = vault;
                    ActivePassphrase = p1;
                    DialogResult = DialogResult.OK;
                    Close();
                }
                catch (Exception ex) { _lblStatus.Text = "Kurulum hatasi: " + ex.Message; }
                return;
            }

            try
            {
                var vault = CryptoUtil.OpenEncryptedVault(_vaultPath, p1);
                bool known = vault.authorizedControllers.Any(c => string.Equals(c.hwid, _localHwid, StringComparison.OrdinalIgnoreCase));
                if (!known && !_chkAuthorize.Checked)
                {
                    _lblStatus.Text = "BU BILGISAYAR YETKILI KONTROL MERKEZI LISTESINDE DEGIL! Ev/yeni PC'nizi yetkilendirmek icin ustteki kutuyu isaretleyip tekrar deneyin.";
                    return;
                }
                if (!known && _chkAuthorize.Checked)
                {
                    vault.authorizedControllers.Add(new ControllerRecord
                    {
                        pcName = Environment.MachineName,
                        hwid = _localHwid,
                        authorizedAtUtc = DateTime.UtcNow.ToString("o")
                    });
                    CryptoUtil.SaveEncryptedVault(_vaultPath, vault, p1, false);
                }
                UnlockedVault = vault;
                ActivePassphrase = p1;
                DialogResult = DialogResult.OK;
                Close();
            }
            catch
            {
                _lblStatus.Text = "Yonetici Ana Sifresi hatali! Kasa acilmadi.";
            }
        }
    }

    public class MainManagerForm : Form
    {
        private readonly string _vaultPath;
        private readonly AdminVaultData _vault;
        private string _passphrase;
        private readonly string _localHwid;

        private TextBox _txtCust, _txtHwid, _txtDays, _txtRemoteUrl, _txtTokenOut;
        private ComboBox _cmbTier;
        private ListView _lvCustomers, _lvControllers;
        private Label _lblInfo;

        public MainManagerForm(string vaultPath, AdminVaultData vault, string passphrase, string localHwid)
        {
            _vaultPath = vaultPath;
            _vault = vault;
            _passphrase = passphrase;
            _localHwid = localHwid;

            Text = "JEV-Brain Yonetici Lisans Merkezi (Tasınabilir / Google Drive)";
            Width = 980;
            Height = 680;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(16, 19, 26);
            ForeColor = Color.FromArgb(240, 242, 247);
            Font = new Font("Segoe UI", 9.5f);

            var topBar = new Label
            {
                Dock = DockStyle.Top, Height = 36, Padding = new Padding(12, 8, 12, 4),
                BackColor = Color.FromArgb(24, 29, 39), ForeColor = Color.FromArgb(140, 200, 255),
                Text = "Aktif Kontrol PC: " + Environment.MachineName + " (" + _localHwid + ")  •  Kasa Anahtari: " + (_vault.kid ?? "-")
            };
            Controls.Add(topBar);

            var tabs = new TabControl { Dock = DockStyle.Fill };
            tabs.TabPages.Add(BuildIssueTab());
            tabs.TabPages.Add(BuildCustomersTab());
            tabs.TabPages.Add(BuildControllersTab());
            tabs.TabPages.Add(BuildUpdatePublishTab());
            Controls.Add(tabs);
            tabs.BringToFront();

            _lblInfo = new Label { Dock = DockStyle.Bottom, Height = 30, Padding = new Padding(12, 6, 12, 4), BackColor = Color.FromArgb(22, 26, 35), ForeColor = Color.FromArgb(120, 235, 160), Text = "Hazir." };
            Controls.Add(_lblInfo);

            RefreshLists();
        }

        private TabPage BuildIssueTab()
        {
            var p = new TabPage("1. Lisans Anahtari Uret") { BackColor = Color.FromArgb(18, 22, 30), Padding = new Padding(16) };
            int y = 16;
            p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = "Musteri Adi / Not:" });
            _txtCust = new TextBox { Left = 280, Top = y - 2, Width = 360, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            p.Controls.Add(_txtCust);
            y += 34;

            p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = "Musteri Cihaz Kodu (JEV-XXXX-XXXX-XXXX):" });
            _txtHwid = new TextBox { Left = 280, Top = y - 2, Width = 240, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            var btnUseThisPc = new Button { Left = 528, Top = y - 3, Width = 160, Height = 26, Text = "Bu PC Kodunu Koy" };
            btnUseThisPc.Click += (s, e) => { _txtHwid.Text = _localHwid; };
            p.Controls.Add(_txtHwid);
            p.Controls.Add(btnUseThisPc);
            y += 34;

            p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = "Paket / Yetki Tipi:" });
            _cmbTier = new ComboBox { Left = 280, Top = y - 2, Width = 240, DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            _cmbTier.Items.AddRange(new object[] { "CLIENT (Cihaza Kilitli Sureli)", "OWNER_UNLIMITED (Yonetici Suresiz)" });
            _cmbTier.SelectedIndex = 0;
            p.Controls.Add(_cmbTier);
            y += 34;

            p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = "Uyelik Suresi (Gun):" });
            _txtDays = new TextBox { Left = 280, Top = y - 2, Width = 90, Text = "30", BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            p.Controls.Add(_txtDays);
            int bx = 380;
            foreach (var d in new[] { 7, 30, 90, 365 })
            {
                int daysVal = d;
                var b = new Button { Left = bx, Top = y - 3, Width = 68, Height = 26, Text = daysVal + " Gun" };
                b.Click += (s, e) => { _txtDays.Text = daysVal.ToString(); };
                p.Controls.Add(b);
                bx += 74;
            }
            y += 34;

            p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = "Uzaktan Kontrol URL (Opsiyonel):" });
            _txtRemoteUrl = new TextBox { Left = 280, Top = y - 2, Width = 480, BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
            p.Controls.Add(_txtRemoteUrl);
            y += 40;

            var btnIssue = new Button { Left = 16, Top = y, Width = 290, Height = 36, BackColor = Color.FromArgb(25, 165, 86), ForeColor = Color.White, FlatStyle = FlatStyle.Flat, Text = "Imzali Lisans Anahtari Uret & Kopyala" };
            btnIssue.Click += OnIssueClick;
            p.Controls.Add(btnIssue);
            y += 46;

            p.Controls.Add(new Label { Left = 16, Top = y, Width = 400, Text = "Uretilen Lisans Anahtari (Musteriye Gonderilecek):" });
            y += 22;
            _txtTokenOut = new TextBox { Left = 16, Top = y, Width = 910, Height = 210, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Font = new Font("Consolas", 9.5f), BackColor = Color.FromArgb(12, 14, 20), ForeColor = Color.FromArgb(120, 235, 160) };
            p.Controls.Add(_txtTokenOut);
            return p;
        }

        private TabPage BuildCustomersTab()
        {
            var p = new TabPage("2. Musteri Listesi, Uzatma & Iptal") { BackColor = Color.FromArgb(18, 22, 30), Padding = new Padding(12) };
            _lvCustomers = new ListView { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, GridLines = true, BackColor = Color.FromArgb(24, 28, 38), ForeColor = Color.White };
            _lvCustomers.Columns.Add("Musteri", 160);
            _lvCustomers.Columns.Add("Cihaz Kodu (HWID)", 150);
            _lvCustomers.Columns.Add("Paket", 100);
            _lvCustomers.Columns.Add("Bitis Tarihi", 160);
            _lvCustomers.Columns.Add("Kalan", 90);
            _lvCustomers.Columns.Add("Durum", 120);
            _lvCustomers.Columns.Add("Lisans ID", 130);
            p.Controls.Add(_lvCustomers);

            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(4, 8, 4, 4) };
            var bCopy = new Button { Width = 170, Height = 30, Text = "Anahtari Kopyala" };
            bCopy.Click += (s, e) => {
                var rec = SelectedCustomer();
                if (rec == null || string.IsNullOrEmpty(rec.lastToken)) return;
                Clipboard.SetText(rec.lastToken);
                _lblInfo.Text = rec.customer + " anahtari panoya kopyalandi.";
            };
            var bExtend = new Button { Width = 180, Height = 30, Text = "+30 Gun Uzat (Yeni Anahtar)" };
            bExtend.Click += (s, e) => ExtendSelected(30);
            var bToggleRevoke = new Button { Width = 170, Height = 30, Text = "Askiya Al / Ac" };
            bToggleRevoke.Click += ToggleRevokeSelected;
            var bManifest = new Button { Width = 280, Height = 30, BackColor = Color.FromArgb(46, 128, 226), ForeColor = Color.White, FlatStyle = FlatStyle.Flat, Text = "uzaktan-kontrol.json Disa Aktar" };
            bManifest.Click += ExportManifestClick;
            bar.Controls.AddRange(new Control[] { bCopy, bExtend, bToggleRevoke, bManifest });
            p.Controls.Add(bar);
            return p;
        }

        private TabPage BuildControllersTab()
        {
            var p = new TabPage("3. Yetkili Kontrol Bilgisayarlari (Ev / Is PC)") { BackColor = Color.FromArgb(18, 22, 30), Padding = new Padding(12) };
            var desc = new Label { Dock = DockStyle.Top, Height = 44, Text = "Bu listedeki bilgisayarlar Google Drive'daki bu kasayi ekstra uyari olmadan sifreyle acabilir. Isyeri PC yetkisini kaldirip sadece Ev PC'yi birakabilirsiniz." };
            _lvControllers = new ListView { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, GridLines = true, BackColor = Color.FromArgb(24, 28, 38), ForeColor = Color.White };
            _lvControllers.Columns.Add("Bilgisayar Adi", 220);
            _lvControllers.Columns.Add("Cihaz Kodu (HWID)", 200);
            _lvControllers.Columns.Add("Yetkilendirme Tarihi (UTC)", 240);
            p.Controls.Add(_lvControllers);
            p.Controls.Add(desc);

            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(4, 8, 4, 4) };
            var bOnlyMe = new Button { Width = 310, Height = 30, BackColor = Color.FromArgb(200, 95, 45), ForeColor = Color.White, FlatStyle = FlatStyle.Flat, Text = "Sadece Bu PC Yetkili Kalsin (Digerlerini Kaldir)" };
            bOnlyMe.Click += (s, e) => {
                _vault.authorizedControllers.RemoveAll(c => !string.Equals(c.hwid, _localHwid, StringComparison.OrdinalIgnoreCase));
                if (!_vault.authorizedControllers.Any(c => string.Equals(c.hwid, _localHwid, StringComparison.OrdinalIgnoreCase)))
                {
                    _vault.authorizedControllers.Add(new ControllerRecord { pcName = Environment.MachineName, hwid = _localHwid, authorizedAtUtc = DateTime.UtcNow.ToString("o") });
                }
                SaveVault();
                RefreshLists();
                _lblInfo.Text = "Artik sadece bu bilgisayar (" + Environment.MachineName + ") yetkili kontrol merkezi.";
            };
            var bRemoveSel = new Button { Width = 180, Height = 30, Text = "Secili PC Yetkisini Kaldir" };
            bRemoveSel.Click += (s, e) => {
                if (_lvControllers.SelectedItems.Count == 0) return;
                string h = _lvControllers.SelectedItems[0].SubItems[1].Text;
                if (string.Equals(h, _localHwid, StringComparison.OrdinalIgnoreCase) && _vault.authorizedControllers.Count <= 1)
                {
                    MessageBox.Show("Son yetkili bilgisayari kaldiramazsiniz.", "Uyari"); return;
                }
                _vault.authorizedControllers.RemoveAll(c => string.Equals(c.hwid, h, StringComparison.OrdinalIgnoreCase));
                SaveVault();
                RefreshLists();
            };
            var bExportPub = new Button { Width = 220, Height = 30, Text = "license-public-key.json Kaydet" };
            bExportPub.Click += (s, e) => {
                string pubPath = Path.Combine(Path.GetDirectoryName(_vaultPath), "license-public-key.json");
                var js = new JavaScriptSerializer();
                File.WriteAllText(pubPath, js.Serialize(_vault.pubJwk), new UTF8Encoding(false));
                _lblInfo.Text = "Genel dogrulama anahtari yazildi: " + pubPath;
            };
            bar.Controls.AddRange(new Control[] { bOnlyMe, bRemoveSel, bExportPub });
            p.Controls.Add(bar);
            return p;
        }

        private TabPage BuildUpdatePublishTab()
        {
            var p = new TabPage("4. Guncelleme Yayinla (PC & APK)") { BackColor = Color.FromArgb(18, 22, 30), Padding = new Padding(16) };
            int y = 16;
            Func<string, string, int, TextBox> addField = (lbl, defVal, width) =>
            {
                p.Controls.Add(new Label { Left = 16, Top = y, Width = 260, Text = lbl });
                var tb = new TextBox { Left = 280, Top = y - 2, Width = width, Text = defVal ?? "", BackColor = Color.FromArgb(28, 33, 44), ForeColor = Color.White };
                p.Controls.Add(tb);
                y += 34;
                return tb;
            };
            var txtZip = addField("PC Guncelleme Arsivi (.zip):", "", 490);
            var btnPickZip = new Button { Left = 778, Top = 13, Width = 140, Height = 26, Text = "Zip Dosyasi Sec..." };
            p.Controls.Add(btnPickZip);
            var txtPcRel = addField("PC Surum Etiketi:", "R2544.263", 220);
            var txtOffVer = addField("Office Surum Etiketi:", "2.5.213-R2544.263-JEV-Brain", 320);
            var txtPcUrl = addField("PC Zip Indirme Linki (Drive / HTTPS):", "", 640);
            var txtExeUrl = addField("Tam Kurulum EXE Linki (Opsiyonel):", "", 640);
            var txtApkVer = addField("Android APK Surumu:", "9.5.150", 220);
            var txtApkUrl = addField("Android APK Indirme Linki:", "", 640);
            var txtDriveUrl = addField("Google Drive jev-spartacus Linki:", "", 640);
            var txtNotes = addField("Musteriye Surum Notu (Turkce):", "Yeni otomatik guncelleme ve koruma kalkanlari.", 640);

            btnPickZip.Click += (s, e) =>
            {
                using (var dlg = new OpenFileDialog { Filter = "Guncelleme Zip|*.zip|Tum Dosyalar|*.*" })
                {
                    if (dlg.ShowDialog() == DialogResult.OK) txtZip.Text = dlg.FileName;
                }
            };

            var btnSignPub = new Button
            {
                Left = 16, Top = y + 6, Width = 360, Height = 36,
                BackColor = Color.FromArgb(46, 128, 226), ForeColor = Color.White, FlatStyle = FlatStyle.Flat,
                Text = "Imzali jev-update-manifest.json Olustur"
            };
            btnSignPub.Click += (s, e) =>
            {
                string zipFile = (txtZip.Text ?? "").Trim();
                if (string.IsNullOrEmpty(zipFile) || !File.Exists(zipFile))
                {
                    MessageBox.Show("Gecerli bir PC guncelleme .zip dosyasi secin.", "Uyari"); return;
                }
                string sha = CryptoUtil.ComputeSha256Hex(zipFile);
                long sz = new FileInfo(zipFile).Length;
                var mf = CryptoUtil.BuildSignedUpdateManifest(
                    _vault, txtPcRel.Text, txtOffVer.Text, sha, sz, txtPcUrl.Text, txtExeUrl.Text,
                    txtApkVer.Text, "", txtApkUrl.Text, txtDriveUrl.Text, txtNotes.Text);
                string outPath = Path.Combine(Path.GetDirectoryName(_vaultPath), "jev-update-manifest.json");
                var js = new JavaScriptSerializer { MaxJsonLength = 4194304 };
                File.WriteAllText(outPath, js.Serialize(mf), new UTF8Encoding(false));
                _lblInfo.Text = "Imzali guncelleme manifestosu yazildi: " + outPath + " (SHA256=" + sha.Substring(0, 12) + "...)";
            };
            p.Controls.Add(btnSignPub);
            return p;
        }

        private void SaveVault()
        {
            CryptoUtil.SaveEncryptedVault(_vaultPath, _vault, _passphrase, false);
        }

        private CustomerLicenseRecord SelectedCustomer()
        {
            if (_lvCustomers.SelectedItems.Count == 0) return null;
            string lid = _lvCustomers.SelectedItems[0].SubItems[6].Text;
            return _vault.customers.FirstOrDefault(c => c.lid == lid);
        }

        private void OnIssueClick(object sender, EventArgs e)
        {
            string cust = (_txtCust.Text ?? "").Trim();
            string hwid = (_txtHwid.Text ?? "").Trim().ToUpperInvariant();
            bool isOwner = _cmbTier.SelectedIndex == 1;
            int days;
            if (string.IsNullOrEmpty(cust)) { MessageBox.Show("Musteri adi girin."); return; }
            if (!isOwner && !Regex.IsMatch(hwid, @"^JEV-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$"))
            {
                MessageBox.Show("Gecerli bir Cihaz Kodu girin (ornek: JEV-1A2B-3C4D-5E6F)."); return;
            }
            if (!int.TryParse((_txtDays.Text ?? "").Trim(), out days) || days < 1 || days > 3650)
            {
                MessageBox.Show("Gun sayisi 1 ile 3650 arasinda olmalidir."); return;
            }
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            long expMs = nowMs + (long)days * 86400000L;
            string lid = "LIC-" + DateTime.UtcNow.ToString("yyyyMMdd") + "-" + Guid.NewGuid().ToString("N").Substring(0, 6).ToUpperInvariant();
            string tier = isOwner ? "OWNER_UNLIMITED" : "CLIENT";
            string plan = isOwner ? "YONETICI_SINIRSIZ" : (days + "_GUN_UYELIK");
            string remoteUrl = (_txtRemoteUrl.Text ?? "").Trim();
            var payload = new { v = 1, lid, kid = _vault.kid, hwid = isOwner ? _localHwid : hwid, customer = cust, plan, tier, iat = nowMs, exp = expMs, remoteUrl };
            string token = CryptoUtil.SignPayload(_vault.privateXml, payload, "JEV1");

            var rec = new CustomerLicenseRecord
            {
                lid = lid, customer = cust, hwid = isOwner ? _localHwid : hwid, plan = plan, tier = tier,
                createdAtMs = nowMs, expiresAtMs = expMs, revoked = false, remoteUrl = remoteUrl, lastToken = token
            };
            _vault.customers.Insert(0, rec);
            SaveVault();
            RefreshLists();
            _txtTokenOut.Text = token;
            try { Clipboard.SetText(token); } catch { }
            _lblInfo.Text = cust + " icin " + days + " gunluk imzali lisans uretildi ve panoya kopyalandi!";
        }

        private void ExtendSelected(int addDays)
        {
            var rec = SelectedCustomer();
            if (rec == null) return;
            long baseMs = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), rec.expiresAtMs);
            rec.expiresAtMs = baseMs + (long)addDays * 86400000L;
            rec.revoked = false;
            var payload = new { v = 1, lid = rec.lid, kid = _vault.kid, hwid = rec.hwid, customer = rec.customer, plan = rec.plan, tier = rec.tier, iat = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), exp = rec.expiresAtMs, remoteUrl = rec.remoteUrl ?? "" };
            rec.lastToken = CryptoUtil.SignPayload(_vault.privateXml, payload, "JEV1");
            SaveVault();
            RefreshLists();
            try { Clipboard.SetText(rec.lastToken); } catch { }
            _txtTokenOut.Text = rec.lastToken;
            _lblInfo.Text = rec.customer + " +" + addDays + " gun uzatildi; yeni anahtar kopyalandi (veya uzaktan-kontrol.json guncelleyin).";
        }

        private void ToggleRevokeSelected(object sender, EventArgs e)
        {
            var rec = SelectedCustomer();
            if (rec == null) return;
            rec.revoked = !rec.revoked;
            SaveVault();
            RefreshLists();
            _lblInfo.Text = rec.customer + (rec.revoked ? " ASKIYA ALINDI (uzaktan-kontrol.json disa aktarin)." : " tekrar AKTIF edildi.");
        }

        private void ExportManifestClick(object sender, EventArgs e)
        {
            string outPath = Path.Combine(Path.GetDirectoryName(_vaultPath), "uzaktan-kontrol.json");
            var manifest = CryptoUtil.BuildSignedManifest(_vault);
            var js = new JavaScriptSerializer { MaxJsonLength = 4194304 };
            File.WriteAllText(outPath, js.Serialize(manifest), new UTF8Encoding(false));
            _lblInfo.Text = "Imzali uzaktan kontrol dosyasi kaydedildi: " + outPath;
        }

        private void RefreshLists()
        {
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _lvCustomers.Items.Clear();
            foreach (var c in _vault.customers ?? new List<CustomerLicenseRecord>())
            {
                var expDt = DateTimeOffset.FromUnixTimeMilliseconds(c.expiresAtMs).ToLocalTime();
                int rem = (int)Math.Max(0, Math.Ceiling((c.expiresAtMs - nowMs) / 86400000.0));
                string st = c.revoked ? "ASKIDA/IPTAL" : (c.tier == "OWNER_UNLIMITED" ? "SINIRSIZ" : (nowMs >= c.expiresAtMs ? "SURESI DOLDU" : "AKTIF"));
                var item = new ListViewItem(new[] { c.customer ?? "", c.hwid ?? "", c.plan ?? "", expDt.ToString("yyyy-MM-dd HH:mm"), c.tier == "OWNER_UNLIMITED" ? "∞" : (rem + " gun"), st, c.lid ?? "" });
                _lvCustomers.Items.Add(item);
            }
            _lvControllers.Items.Clear();
            foreach (var ctrl in _vault.authorizedControllers ?? new List<ControllerRecord>())
            {
                string mark = string.Equals(ctrl.hwid, _localHwid, StringComparison.OrdinalIgnoreCase) ? " [BU PC]" : "";
                _lvControllers.Items.Add(new ListViewItem(new[] { (ctrl.pcName ?? "") + mark, ctrl.hwid ?? "", ctrl.authorizedAtUtc ?? "" }));
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            if (args.Length >= 3 && args[0] == "--bootstrap-vault")
            {
                string vaultPath = Path.GetFullPath(args[1]);
                string pubPath = Path.GetFullPath(args[2]);
                AdminVaultData vault;
                CryptoUtil.CreateRsaVault(out vault);
                CryptoUtil.SaveEncryptedVault(vaultPath, vault, "", true);
                string pubDir = Path.GetDirectoryName(pubPath);
                if (!string.IsNullOrEmpty(pubDir)) Directory.CreateDirectory(pubDir);
                var js = new JavaScriptSerializer();
                File.WriteAllText(pubPath, js.Serialize(vault.pubJwk), new UTF8Encoding(false));
                Console.WriteLine("BOOTSTRAP_OK kid=" + vault.kid);
                return 0;
            }

            if (args.Length >= 2 && args[0] == "--self-test")
            {
                return RunSelfTest(Path.GetFullPath(args[1]));
            }

            if (args.Length >= 7 && args[0] == "--sign-update-manifest")
            {
                string vaultPath = Path.GetFullPath(args[1]);
                string outManifestPath = Path.GetFullPath(args[2]);
                string pcRelease = args[3];
                string officeVersion = args[4];
                string zipPath = Path.GetFullPath(args[5]);
                string apkVersion = args[6];
                string pcUpdateUrl = (args.Length > 7 && args[7] != "-") ? args[7] : "";
                string apkUrl = (args.Length > 8 && args[8] != "-") ? args[8] : "";
                string driveFolderUrl = (args.Length > 9 && args[9] != "-") ? args[9] : "";
                string notesTr = (args.Length > 10 && args[10] != "-") ? args[10] : "";
                string pass = Environment.GetEnvironmentVariable("JEV_VAULT_PASSPHRASE") ?? "";
                var vault = CryptoUtil.OpenEncryptedVault(vaultPath, pass);
                string sha = CryptoUtil.ComputeSha256Hex(zipPath);
                long sz = new FileInfo(zipPath).Length;
                var mf = CryptoUtil.BuildSignedUpdateManifest(
                    vault, pcRelease, officeVersion, sha, sz, pcUpdateUrl, "", apkVersion, "", apkUrl, driveFolderUrl, notesTr);
                string outDir = Path.GetDirectoryName(outManifestPath);
                if (!string.IsNullOrEmpty(outDir)) Directory.CreateDirectory(outDir);
                var js = new JavaScriptSerializer { MaxJsonLength = 4194304 };
                File.WriteAllText(outManifestPath, js.Serialize(mf) + "\n", new UTF8Encoding(false));
                Console.WriteLine("UPDATE_MANIFEST_OK release=" + pcRelease + " sha256=" + sha);
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            string defaultVault = Path.Combine(exeDir, "JEV-Admin-Kasa.jevvault");
            if (!File.Exists(defaultVault))
            {
                AdminVaultData v;
                CryptoUtil.CreateRsaVault(out v);
                CryptoUtil.SaveEncryptedVault(defaultVault, v, "", true);
                var js = new JavaScriptSerializer();
                File.WriteAllText(Path.Combine(exeDir, "license-public-key.json"), js.Serialize(v.pubJwk), new UTF8Encoding(false));
            }

            string localHwid = CryptoUtil.ComputeHardwareId();
            using (var unlock = new UnlockForm(defaultVault, localHwid))
            {
                if (unlock.ShowDialog() != DialogResult.OK || unlock.UnlockedVault == null) return 0;
                Application.Run(new MainManagerForm(defaultVault, unlock.UnlockedVault, unlock.ActivePassphrase, localHwid));
            }
            return 0;
        }

        private static int RunSelfTest(string dir)
        {
            Directory.CreateDirectory(dir);
            string vaultPath = Path.Combine(dir, "JEV-Admin-Kasa.jevvault");
            string pubPath = Path.Combine(dir, "license-public-key.json");
            AdminVaultData v;
            CryptoUtil.CreateRsaVault(out v);
            CryptoUtil.SaveEncryptedVault(vaultPath, v, "", true);
            var js = new JavaScriptSerializer();
            File.WriteAllText(pubPath, js.Serialize(v.pubJwk), new UTF8Encoding(false));

            var vBoot = CryptoUtil.OpenEncryptedVault(vaultPath, "");
            vBoot.authorizedControllers.Add(new ControllerRecord { pcName = "WORK-PC", hwid = "JEV-1111-2222-3333", authorizedAtUtc = DateTime.UtcNow.ToString("o") });
            CryptoUtil.SaveEncryptedVault(vaultPath, vBoot, "EvVeIsSifrem2026!", false);

            bool wrongBlocked = false;
            try { CryptoUtil.OpenEncryptedVault(vaultPath, "YanlisSifre"); } catch { wrongBlocked = true; }
            if (!wrongBlocked) return 2;

            var vHome = CryptoUtil.OpenEncryptedVault(vaultPath, "EvVeIsSifrem2026!");
            vHome.authorizedControllers.RemoveAll(c => c.hwid == "JEV-1111-2222-3333");
            vHome.authorizedControllers.Add(new ControllerRecord { pcName = "HOME-PC", hwid = "JEV-AAAA-BBBB-CCCC", authorizedAtUtc = DateTime.UtcNow.ToString("o") });

            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            string targetHwid = CryptoUtil.ComputeHardwareId();
            var payload = new { v = 1, lid = "LIC-TEST-1", kid = vHome.kid, hwid = targetHwid, customer = "TestMusteri", plan = "30_GUN_UYELIK", tier = "CLIENT", iat = nowMs, exp = nowMs + 30L * 86400000L, remoteUrl = "" };
            string token = CryptoUtil.SignPayload(vHome.privateXml, payload, "JEV1");
            vHome.customers.Add(new CustomerLicenseRecord { lid = "LIC-TEST-1", customer = "TestMusteri", hwid = targetHwid, plan = "30_GUN_UYELIK", tier = "CLIENT", createdAtMs = nowMs, expiresAtMs = nowMs + 30L * 86400000L, revoked = false, lastToken = token });
            CryptoUtil.SaveEncryptedVault(vaultPath, vHome, "EvVeIsSifrem2026!", false);

            var manifest = CryptoUtil.BuildSignedManifest(vHome);
            string manifestPath = Path.Combine(dir, "uzaktan-kontrol.json");
            File.WriteAllText(manifestPath, js.Serialize(manifest), new UTF8Encoding(false));
            File.WriteAllText(Path.Combine(dir, "sample-token.txt"), token, new UTF8Encoding(false));
            var updManifest = CryptoUtil.BuildSignedUpdateManifest(
                vHome, "R2544.260", "2.5.210-R2544.260-JEV-Brain",
                "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 12345,
                "https://example.com/update.zip", "", "9.5.150", "", "https://example.com/app.apk", "", "Test guncelleme");
            if (!updManifest.ContainsKey("sigB64Url") || string.IsNullOrEmpty(Convert.ToString(updManifest["sigB64Url"]))) return 3;
            Console.WriteLine("SELF_TEST_OK hwid=" + targetHwid + " controllers=" + vHome.authorizedControllers.Count);
            return 0;
        }
    }
}
