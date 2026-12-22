// The rotating code of the attendance kiosk (fixed contract with the server):
//   secret = 32 bytes, base64url in kiosk.txt
//   step   = floor(unix_seconds / 15)
//   code   = HMAC-SHA256(secret, ASCII decimal string of step) -> first 4 bytes big-endian uint32 -> mod 100000000 -> 8 digits, zero padded
//   QR text = <url>?k=<id>&t=<step>&c=<code>
// C# 2.0 syntax only.
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace GoldFlowKiosk
{
    public class KioskConfig
    {
        public string Id = "";
        public byte[] Secret;
        public string Url = "";
        public string Plant = "";
        public int Size = 220;
        /// <summary>Why the config is not usable (empty when it is).</summary>
        public string Error = "";

        public bool Ok { get { return Error.Length == 0; } }

        /// <summary>Parse kiosk.txt: key=value lines, CRLF or LF, blank lines and lines starting with # ignored.</summary>
        public static KioskConfig Parse(string text)
        {
            KioskConfig c = new KioskConfig();
            if (text == null) { c.Error = "kiosk.txt missing"; return c; }
            if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
            string secretText = "";
            string[] lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
            for (int i = 0; i < lines.Length; i++)
            {
                string line = lines[i].Trim();
                if (line.Length == 0 || line[0] == '#') continue;
                int eq = line.IndexOf('=');
                if (eq <= 0) continue;
                string key = line.Substring(0, eq).Trim().ToLowerInvariant();
                string val = line.Substring(eq + 1).Trim();
                if (key == "id") c.Id = val;
                else if (key == "secret") secretText = val;
                else if (key == "url") c.Url = val;
                else if (key == "plant") c.Plant = val;
                else if (key == "size")
                {
                    int s;
                    if (int.TryParse(val, out s) && s >= 120 && s <= 600) c.Size = s;
                }
            }
            if (c.Id.Length == 0) { c.Error = "kiosk.txt: id missing"; return c; }
            if (c.Url.Length == 0 || !(c.Url.StartsWith("https://") || c.Url.StartsWith("http://"))) { c.Error = "kiosk.txt: url missing or bad"; return c; }
            byte[] secret = KioskCode.Base64UrlDecode(secretText);
            if (secret == null || secret.Length != 32) { c.Error = "kiosk.txt: secret must be 32 bytes (base64url)"; return c; }
            c.Secret = secret;
            return c;
        }
    }

    public static class KioskCode
    {
        public const int StepSeconds = 15;

        public static long StepOf(long unixSeconds)
        {
            return unixSeconds / StepSeconds;
        }

        public static long UnixNow()
        {
            TimeSpan t = DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return (long)Math.Floor(t.TotalSeconds);
        }

        public static string Code(byte[] secret, long step)
        {
            HMACSHA256 h = new HMACSHA256(secret);
            byte[] mac = h.ComputeHash(Encoding.ASCII.GetBytes(step.ToString(System.Globalization.CultureInfo.InvariantCulture)));
            uint n = ((uint)mac[0] << 24) | ((uint)mac[1] << 16) | ((uint)mac[2] << 8) | (uint)mac[3];
            return (n % 100000000u).ToString(System.Globalization.CultureInfo.InvariantCulture).PadLeft(8, '0');
        }

        public static byte[] Base64UrlDecode(string s)
        {
            if (s == null) return null;
            s = s.Trim().Replace('-', '+').Replace('_', '/');
            while (s.Length % 4 != 0) s += "=";
            try { return Convert.FromBase64String(s); }
            catch (FormatException) { return null; }
        }

        /// <summary>The id as it goes into the query string: anything but letters, digits and - _ . ~ is percent-encoded.</summary>
        public static string QueryEscape(string s)
        {
            StringBuilder sb = new StringBuilder();
            byte[] bytes = Encoding.UTF8.GetBytes(s);
            for (int i = 0; i < bytes.Length; i++)
            {
                char c = (char)bytes[i];
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') sb.Append(c);
                else sb.Append('%').Append(bytes[i].ToString("X2"));
            }
            return sb.ToString();
        }

        public static string QrText(KioskConfig cfg, long unixSeconds)
        {
            long step = StepOf(unixSeconds);
            return cfg.Url + "?k=" + QueryEscape(cfg.Id) + "&t=" + step.ToString(System.Globalization.CultureInfo.InvariantCulture) + "&c=" + Code(cfg.Secret, step);
        }
    }
}
