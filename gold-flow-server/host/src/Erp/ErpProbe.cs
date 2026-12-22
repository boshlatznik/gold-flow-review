using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Erp
{
    /// <summary>One program in Windows' uninstall list that looks like Hashavshevet (its name or publisher).</summary>
    public sealed class ErpProduct
    {
        public string Name;
        public string Version;
        public string Publisher;
        public string Location;
    }

    /// <summary>One SQL Server instance named in the registry, and the state of its service (MSSQL$name).</summary>
    public sealed class SqlInstance
    {
        public string Name;
        public string Service;
        /// <summary>"Running", "Stopped", … or null when the service is not installed</summary>
        public string State;
    }

    /// <summary>A file that was looked at: its path, and only its size, date and version. Never its contents.</summary>
    public sealed class ErpFile
    {
        public string Path;
        public long Size;
        public string Modified;
        public string Version;
    }

    /// <summary>
    /// What the Windows side of discovery found (docs/specs/gold-flow-server.md §4, ERP: Hashavshevet): the Wizsoft registry keys and
    /// the folders they name, the uninstall entries, the main program's version, and the SQL instances with their service state. The
    /// roles page reads it for "מחבר חשבשבת" (installed? SQL running?), and the ERP service hands it to the erp-hashavshevet module,
    /// which adds the folders (names, sizes and dates) and the interface folder. Nothing here is a secret: a registry value whose name
    /// looks like a password or a key is never read.
    /// </summary>
    public sealed class ErpFacts
    {
        public List<string> RegistryKeys = new List<string>();
        /// <summary>registry value name → a folder or file path it holds ("InstallDir" → "C:\Hash7")</summary>
        public List<KeyValuePair<string, string>> RegistryPaths = new List<KeyValuePair<string, string>>();
        public List<ErpProduct> Products = new List<ErpProduct>();
        public ErpFile MainExe;
        public List<SqlInstance> SqlInstances = new List<SqlInstance>();
        public List<string> Errors = new List<string>();

        public bool Installed { get { return Products.Count > 0 || RegistryKeys.Count > 0 || MainExe != null; } }
        public bool SqlRunning { get { return SqlInstances.Any(i => i.State == "Running"); } }

        /// <summary>The folders to look at: what the registry and the uninstall entries name, then the known roots. No duplicates.</summary>
        public List<string> Roots()
        {
            var list = new List<string>();
            Action<string> add = p =>
            {
                if (string.IsNullOrWhiteSpace(p)) return;
                var dir = p.Trim().Trim('"');
                // a value that names a file (…\Has.exe): its folder. Windows paths, split by hand (the same on every platform the tests run on)
                var cut = dir.TrimEnd('\\').LastIndexOf('\\');
                if (!dir.EndsWith("\\", StringComparison.Ordinal) && cut > 1 && dir.Substring(cut + 1).Contains(".")) dir = dir.Substring(0, cut);
                dir = dir.TrimEnd('\\');
                if (dir.Length < 3) return;
                if (!list.Any(x => string.Equals(x, dir, StringComparison.OrdinalIgnoreCase))) list.Add(dir);
            };
            foreach (var p in Products) add(p.Location);
            foreach (var kv in RegistryPaths) add(kv.Value);
            if (MainExe != null) add(MainExe.Path);
            foreach (var r in ErpProbe.KnownRoots) add(r);
            return list;
        }

        public string ToJson()
        {
            var b = new StringBuilder("{");
            b.Append("\"installed\":").Append(Installed ? "true" : "false");
            b.Append(",\"sqlRunning\":").Append(SqlRunning ? "true" : "false");
            b.Append(",\"registryKeys\":").Append(Json.Array(RegistryKeys));
            b.Append(",\"registryPaths\":[").Append(string.Join(",", RegistryPaths.Select(kv => "{\"name\":" + Json.Quote(kv.Key) + ",\"path\":" + Json.Quote(kv.Value) + "}"))).Append(']');
            b.Append(",\"products\":[").Append(string.Join(",", Products.Select(p => "{\"name\":" + Json.Quote(p.Name) + ",\"version\":" + Json.Quote(p.Version) + ",\"publisher\":" + Json.Quote(p.Publisher) + ",\"location\":" + Json.Quote(p.Location) + "}"))).Append(']');
            b.Append(",\"mainExe\":").Append(MainExe == null ? "null" : "{\"path\":" + Json.Quote(MainExe.Path) + ",\"size\":" + MainExe.Size.ToString(CultureInfo.InvariantCulture) + ",\"modified\":" + Json.Quote(MainExe.Modified) + ",\"version\":" + Json.Quote(MainExe.Version) + "}");
            b.Append(",\"sql\":[").Append(string.Join(",", SqlInstances.Select(i => "{\"name\":" + Json.Quote(i.Name) + ",\"service\":" + Json.Quote(i.Service) + ",\"state\":" + Json.Quote(i.State) + "}"))).Append(']');
            b.Append(",\"roots\":").Append(Json.Array(Roots()));
            b.Append(",\"errors\":").Append(Json.Array(Errors.Take(20)));
            return b.Append('}').ToString();
        }
    }

    /// <summary>What discovery reads from Windows. Real: the registry and the Service Control Manager (WindowsErpSource); fakes in the tests.</summary>
    public interface IErpSource
    {
        /// <summary>the names of the subkeys of HKLM\path (64-bit view when wow64 is false, 32-bit when true); empty when the key is missing</summary>
        IList<string> SubKeys(string path, bool wow64);
        /// <summary>a string value of HKLM\path, or null</summary>
        string Value(string path, string name, bool wow64);
        /// <summary>the names of the values of HKLM\path</summary>
        IList<string> ValueNames(string path, bool wow64);
        /// <summary>the service's state ("Running", "Stopped", …), or null when it is not installed</summary>
        string ServiceState(string name);
        /// <summary>size, date and version of a file, or null when there is none</summary>
        ErpFile FileInfo(string path);
    }

    /// <summary>
    /// The Windows side of Hashavshevet discovery: read only, no SQL, no PowerShell, nothing written. Runs in the setup (the roles
    /// page's requirements) and in the ERP service (GoldFlowErp, under the Hashavshevet account), never in the main service.
    /// </summary>
    public static class ErpProbe
    {
        /// <summary>names that look like Hashavshevet's (the same as the old read-only scan's)</summary>
        public static readonly Regex LooksHash = new Regex("wiz|hash|חשבשבת|winhash|h-erp", RegexOptions.IgnoreCase);
        /// <summary>a registry value with such a name is never read: it could hold a password or a key</summary>
        public static readonly Regex SecretName = new Regex("pass|pwd|secret|token|key|cred|סיסמ", RegexOptions.IgnoreCase);
        static readonly Regex LooksPath = new Regex(@"^(""?)([A-Za-z]:\\|\\\\)");

        /// <summary>the folders where Hashavshevet lives on MAIN SERVER, and the old program's own (hash-import-main-server.md)</summary>
        public static readonly string[] KnownRoots = { @"C:\Hash7", @"C:\wizsoft", @"C:\hash" };
        /// <summary>the main program</summary>
        public const string MainExeName = "Has.exe";

        const string Uninstall = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
        const string SqlNames = @"SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL";

        public static ErpFacts Read(IErpSource s)
        {
            var f = new ErpFacts();
            Try(f, "registry", () => ReadWizsoftKeys(s, f));
            Try(f, "uninstall", () => ReadUninstall(s, f));
            Try(f, "sql", () => ReadSql(s, f));
            Try(f, "exe", () =>
            {
                foreach (var dir in f.Roots())
                {
                    var exe = s.FileInfo(dir.TrimEnd('\\') + "\\" + MainExeName);
                    if (exe != null) { f.MainExe = exe; return; }
                }
            });
            return f;
        }

        static void Try(ErpFacts f, string what, Action a)
        {
            try { a(); }
            catch (Exception e) { f.Errors.Add(what + ": " + e.GetType().Name + ": " + e.Message); }
        }

        /// <summary>HKLM\SOFTWARE\WOW6432Node\Wizsoft* (and the 64-bit SOFTWARE\Wizsoft*): the key names, one level down, and the paths they hold</summary>
        static void ReadWizsoftKeys(IErpSource s, ErpFacts f)
        {
            foreach (var wow in new[] { true, false })
                foreach (var name in s.SubKeys("SOFTWARE", wow).Where(n => n.StartsWith("Wizsoft", StringComparison.OrdinalIgnoreCase)))
                {
                    var key = @"SOFTWARE\" + name;
                    var shown = (wow ? @"HKLM\SOFTWARE\WOW6432Node\" : @"HKLM\SOFTWARE\") + name;
                    if (f.RegistryKeys.Contains(shown)) continue;
                    f.RegistryKeys.Add(shown);
                    ReadPaths(s, key, wow, f);
                    foreach (var sub in s.SubKeys(key, wow).Take(50))
                    {
                        f.RegistryKeys.Add(shown + "\\" + sub);
                        ReadPaths(s, key + "\\" + sub, wow, f);
                    }
                }
        }

        static void ReadPaths(IErpSource s, string key, bool wow, ErpFacts f)
        {
            foreach (var v in s.ValueNames(key, wow).Take(100))
            {
                if (SecretName.IsMatch(v)) continue;
                var value = s.Value(key, v, wow);
                if (value == null || value.Length > 260 || !LooksPath.IsMatch(value)) continue;
                f.RegistryPaths.Add(new KeyValuePair<string, string>(v, value.Trim('"')));
            }
        }

        static void ReadUninstall(IErpSource s, ErpFacts f)
        {
            foreach (var wow in new[] { false, true })
                foreach (var sub in s.SubKeys(Uninstall, wow))
                {
                    var key = Uninstall + "\\" + sub;
                    var name = s.Value(key, "DisplayName", wow);
                    var publisher = s.Value(key, "Publisher", wow);
                    if (!(name != null && LooksHash.IsMatch(name)) && !(publisher != null && LooksHash.IsMatch(publisher))) continue;
                    if (f.Products.Any(p => p.Name == name && p.Version == s.Value(key, "DisplayVersion", wow))) continue;
                    f.Products.Add(new ErpProduct { Name = name, Version = s.Value(key, "DisplayVersion", wow), Publisher = publisher, Location = s.Value(key, "InstallLocation", wow) });
                }
        }

        /// <summary>the instance names (WIZSOFT on MAIN SERVER) and the state of each one's service. No connection to SQL at all.</summary>
        static void ReadSql(IErpSource s, ErpFacts f)
        {
            foreach (var wow in new[] { false, true })
                foreach (var name in s.ValueNames(SqlNames, wow))
                {
                    if (f.SqlInstances.Any(i => string.Equals(i.Name, name, StringComparison.OrdinalIgnoreCase))) continue;
                    var service = string.Equals(name, "MSSQLSERVER", StringComparison.OrdinalIgnoreCase) ? "MSSQLSERVER" : "MSSQL$" + name;
                    f.SqlInstances.Add(new SqlInstance { Name = name, Service = service, State = s.ServiceState(service) });
                }
        }
    }
}
