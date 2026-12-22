using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Update
{
    /// <summary>One file of a release: its path under app\, its sha256 and its size.</summary>
    public sealed class ReleaseFile
    {
        public string Path;
        public string Sha256;
        public long Size;
    }

    /// <summary>An install package the manifest names (0.24.0): the classic zip, the MSIX or its certificate, by sha256 and size.</summary>
    public sealed class ReleasePackage
    {
        public string Kind;
        public string Name;
        public string Sha256;
        public long Size;
    }

    /// <summary>A manifest whose signature held (gold-flow-server/release/manifest.mjs writes it).</summary>
    public sealed class ReleaseManifest
    {
        public string Version;
        public string Urgency;
        public string UrgencyReason;
        public string MinHost;
        public string KeyId;
        public List<ReleaseFile> Files = new List<ReleaseFile>();
        /// <summary>empty for a release made before 0.24.0</summary>
        public List<ReleasePackage> Packages = new List<ReleasePackage>();

        public ReleasePackage Package(string kind) { return Packages.FirstOrDefault(p => p.Kind == kind); }
    }

    /// <summary>Why a release was refused: the text goes to the log, the Event Log and the self-test.</summary>
    public sealed class ReleaseException : Exception
    {
        public ReleaseException(string message) : base(message) { }
    }

    /// <summary>
    /// The release key and the manifest check (docs/specs/gold-flow-server.md §7). The Ed25519 public key compiled into the exe
    /// (release/release-key.pub, embedded) is the only trust anchor: nothing is used whose manifest signature does not hold over the
    /// exact bytes, and no file whose sha256 and size are not that manifest's. Same rules as release/manifest.mjs (a test keeps them).
    /// </summary>
    public static class Release
    {
        public static readonly Regex VersionRe = new Regex(@"^\d{1,3}\.\d{1,3}\.\d{1,4}$");
        public static readonly Regex AllowedFile = new Regex(@"^(?:core\.mjs|files\.json|modules/[a-z0-9-]+\.mjs)$");
        /// <summary>the install packages a manifest may name, each by its fixed file name next to manifest.json (release/manifest.mjs PACKAGES)</summary>
        public static readonly Dictionary<string, string> PackageNames = new Dictionary<string, string>
        {
            { "classic", "GoldFlowServer-classic.zip" },
            { "msix", "GoldFlowServer.msix" },
            { "cer", "GoldFlowServer.cer" },
        };
        public static readonly Regex ForbiddenPath = new Regex(@"(^|/)(hashavshevet|erp-hashavshevet(?!\.mjs$)|hash-[a-z-]*\.ps1|run\.ps1|masofon)", RegexOptions.IgnoreCase);

        /// <summary>The keys this exe trusts: the compiled release key, or none while it is not set ("none").</summary>
        public static IList<byte[]> CompiledKeys()
        {
            try
            {
                return ParsePublicKeys(Setup.Catalog.Resource("release-key.pub"));
            }
            catch (Exception) { return new List<byte[]>(); }
        }

        /// <summary>every line that is not a comment or "none": base64 of 32 bytes (two while the key is rotated, release/KEY.md)</summary>
        public static List<byte[]> ParsePublicKeys(string text)
        {
            var keys = new List<byte[]>();
            foreach (var line in (text ?? "").Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0 && !l.StartsWith("#", StringComparison.Ordinal) && l != "none"))
            {
                var raw = Convert.FromBase64String(line);
                if (raw.Length != 32) throw new FormatException("release key: not 32 bytes");
                keys.Add(raw);
            }
            return keys;
        }

        /// <summary>the first key, or null</summary>
        public static byte[] ParsePublicKey(string text) { return ParsePublicKeys(text).FirstOrDefault(); }

        public static string KeyId(byte[] rawPublic)
        {
            using (var sha = SHA256.Create()) return Hex(sha.ComputeHash(rawPublic)).Substring(0, 16);
        }

        public static string Hex(byte[] b)
        {
            var s = new StringBuilder(b.Length * 2);
            foreach (var x in b) s.Append(x.ToString("x2", CultureInfo.InvariantCulture));
            return s.ToString();
        }

        public static string Sha256(byte[] b)
        {
            using (var sha = SHA256.Create()) return Hex(sha.ComputeHash(b));
        }

        /// <summary>-1, 0, 1 for x.y.z versions</summary>
        public static int Compare(string a, string b)
        {
            var pa = (a ?? "0.0.0").Split('.');
            var pb = (b ?? "0.0.0").Split('.');
            for (var i = 0; i < 3; i++)
            {
                var x = i < pa.Length ? int.Parse(pa[i], CultureInfo.InvariantCulture) : 0;
                var y = i < pb.Length ? int.Parse(pb[i], CultureInfo.InvariantCulture) : 0;
                if (x != y) return x < y ? -1 : 1;
            }
            return 0;
        }

        /// <summary>The manifest, when one of the trusted keys signed these exact bytes and the content is sound; else ReleaseException.</summary>
        public static ReleaseManifest Verify(byte[] manifestBytes, string signatureB64, IList<byte[]> trusted)
        {
            if (trusted == null || trusted.Count == 0) throw new ReleaseException("no release key is compiled into this version: updates are refused until the owner's key is set");
            byte[] sig;
            try { sig = Convert.FromBase64String((signatureB64 ?? "").Trim()); }
            catch (FormatException) { throw new ReleaseException("the signature is not base64"); }
            var key = trusted.FirstOrDefault(k => Ed25519.Verify(k, manifestBytes, sig));
            if (key == null) throw new ReleaseException("the manifest signature does not verify with the release key");
            Dictionary<string, object> o;
            try { o = Json.ParseObject(new UTF8Encoding(false, true).GetString(manifestBytes)); }
            catch (Exception e) { throw new ReleaseException("the manifest is not JSON: " + e.Message); }
            object format;
            if (!o.TryGetValue("format", out format) || !(format is double) || (double)format != 1 || Json.Str(o, "product") != "gold-flow-server")
                throw new ReleaseException("not a GOLD FLOW Server manifest");
            var m = new ReleaseManifest
            {
                Version = Json.Str(o, "version"),
                Urgency = Json.Str(o, "urgency"),
                UrgencyReason = Json.Str(o, "urgencyReason") ?? "",
                MinHost = Json.Str(o, "minHost"),
                KeyId = Json.Str(o, "keyId"),
            };
            if (m.KeyId != KeyId(key)) throw new ReleaseException("the manifest names another key id");
            if (m.Version == null || !VersionRe.IsMatch(m.Version)) throw new ReleaseException("the manifest's version is not x.y.z");
            if (m.MinHost == null || !VersionRe.IsMatch(m.MinHost)) throw new ReleaseException("the manifest's minHost is not x.y.z");
            if (m.Urgency != "normal" && m.Urgency != "critical") throw new ReleaseException("the manifest's urgency is not normal or critical");
            object files;
            if (!o.TryGetValue("files", out files) || !(files is List<object>)) throw new ReleaseException("the manifest has no file list");
            foreach (var x in (List<object>)files)
            {
                var f = x as Dictionary<string, object>;
                object size;
                var rf = new ReleaseFile { Path = Json.Str(f, "path"), Sha256 = Json.Str(f, "sha256"), Size = f != null && f.TryGetValue("size", out size) && size is double ? (long)(double)size : -1 };
                if (rf.Path == null || !AllowedFile.IsMatch(rf.Path) || ForbiddenPath.IsMatch(rf.Path)) throw new ReleaseException("the manifest names a file that may not be in a release: " + rf.Path);
                if (rf.Sha256 == null || !Regex.IsMatch(rf.Sha256, "^[0-9a-f]{64}$") || rf.Size < 0) throw new ReleaseException("a file entry is not sound: " + rf.Path);
                if (m.Files.Any(e => e.Path == rf.Path)) throw new ReleaseException("a file is listed twice: " + rf.Path);
                m.Files.Add(rf);
            }
            if (!m.Files.Any(f => f.Path == "core.mjs")) throw new ReleaseException("the release has no core.mjs");
            object packages;
            if (o.TryGetValue("packages", out packages))
            {
                if (!(packages is List<object>)) throw new ReleaseException("the manifest's packages are not a list");
                foreach (var x in (List<object>)packages)
                {
                    var d = x as Dictionary<string, object>;
                    object size;
                    var p = new ReleasePackage { Kind = Json.Str(d, "kind"), Name = Json.Str(d, "name"), Sha256 = Json.Str(d, "sha256"), Size = d != null && d.TryGetValue("size", out size) && size is double ? (long)(double)size : -1 };
                    string name;
                    if (p.Kind == null || !PackageNames.TryGetValue(p.Kind, out name) || p.Name != name) throw new ReleaseException("the manifest names a package that may not be in a release: " + p.Kind + " " + p.Name);
                    if (p.Sha256 == null || !Regex.IsMatch(p.Sha256, "^[0-9a-f]{64}$") || p.Size <= 0) throw new ReleaseException("a package entry is not sound: " + p.Name);
                    if (m.Packages.Any(e => e.Kind == p.Kind)) throw new ReleaseException("a package is listed twice: " + p.Kind);
                    m.Packages.Add(p);
                }
            }
            return m;
        }

        /// <summary>null when the bytes are the package the manifest names, else why not</summary>
        public static string CheckPackage(ReleasePackage p, byte[] bytes)
        {
            if (bytes == null) return p.Name + ": missing";
            if (bytes.LongLength != p.Size) return p.Name + ": " + bytes.LongLength + " bytes, the manifest says " + p.Size;
            if (Sha256(bytes) != p.Sha256) return p.Name + ": its sha256 is not the manifest's";
            return null;
        }

        /// <summary>null when the bytes are the file the manifest names, else why not</summary>
        public static string CheckFile(ReleaseFile f, byte[] bytes)
        {
            if (bytes == null) return f.Path + ": missing";
            if (bytes.LongLength != f.Size) return f.Path + ": " + bytes.LongLength + " bytes, the manifest says " + f.Size;
            if (Sha256(bytes) != f.Sha256) return f.Path + ": its sha256 is not the manifest's";
            return null;
        }

        /// <summary>Where a release's files may come from: the Blob's public store over HTTPS (127.0.0.1 for tests). The trust is the signature.</summary>
        public static string CheckSource(string manifestUrl)
        {
            Uri u;
            if (!Uri.TryCreate(manifestUrl ?? "", UriKind.Absolute, out u)) return "not a URL";
            var loopback = u.Scheme == Uri.UriSchemeHttp && (u.Host == "127.0.0.1" || u.Host == "localhost");
            if (!loopback && u.Scheme != Uri.UriSchemeHttps) return "not https";
            if (!loopback && !u.Host.EndsWith(".public.blob.vercel-storage.com", StringComparison.OrdinalIgnoreCase)) return "not the release store (" + u.Host + ")";
            if (!u.AbsolutePath.EndsWith("/manifest.json", StringComparison.Ordinal)) return "not a manifest.json";
            if (!string.IsNullOrEmpty(u.Query) || !string.IsNullOrEmpty(u.UserInfo)) return "a query or user name in the URL";
            return null;
        }
    }
}
