using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The attendance role's page (stage 23, the owner 13.12.2026: everything local is set up by the setup, never by hand on one computer):
    /// the folder Adkanit reads adclock.dat from (drop), the folder a person copies into by hand today (compare), the mode, and, when
    /// a folder is on another computer (Adkanit may live only on the former IT person's PC), the Windows account that may write to that share.
    /// </summary>
    public sealed class AdkanitChoice
    {
        public string Mode = "watch";
        public string DropDir = "";
        public string CompareDir = "";
        /// <summary>a share's account (COMPUTER\user or user); its password only as a SecureString, sealed, never written as it is</summary>
        public string ShareUser;
        public SecureString SharePassword;
        /// <summary>a local drop folder: give the service (LocalService) the right to write there; on = the setup adds one ACE</summary>
        public bool GrantWrite;
        /// <summary>set by the apply step: the folder the setup gave LocalService's right to (kept in setup.json, taken back on undo)</summary>
        public string GrantedDir;
    }

    /// <summary>One access rule of a folder, as the write check reads it (pure, so the portable tests can hold the rules).</summary>
    public sealed class AceFact
    {
        public string Sid;
        public bool Allow;
        public int Rights;
        /// <summary>the rule reaches files created in the folder (ObjectInherit)</summary>
        public bool ToFiles;
        /// <summary>the rule is only inherited, it does not apply to the folder itself</summary>
        public bool InheritOnly;
    }

    public static class AdkanitFolders
    {
        public static readonly string[] Modes = { "watch", "parity", "live" };
        static readonly Regex Local = new Regex(@"^[A-Za-z]:\\");
        static readonly Regex Unc = new Regex(@"^\\\\[^\\/:*?""<>|]+\\[^\\/:*?""<>|]+(\\.*)?$");

        public static bool IsUnc(string path) { return path != null && path.StartsWith(@"\\", StringComparison.Ordinal); }

        /// <summary>\\computer\share of a UNC path, or null</summary>
        public static string ShareOf(string path)
        {
            if (!IsUnc(path)) return null;
            var parts = path.Substring(2).Split('\\');
            return parts.Length >= 2 && parts[0].Length > 0 && parts[1].Length > 0 ? @"\\" + parts[0] + "\\" + parts[1] : null;
        }

        /// <summary>a text key when the path cannot be one of these folders, else null (empty = not set)</summary>
        public static string CheckPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            if (path.Length > 240 || path.Any(ch => ch < 32 || "<>\"|?*".IndexOf(ch) >= 0)) return "adkanit.path";
            if (path.StartsWith(@"\\?\", StringComparison.Ordinal) || path.StartsWith(@"\\.\", StringComparison.Ordinal)) return "adkanit.path";
            if (path.Split('\\').Any(seg => seg == ".." || seg == ".")) return "adkanit.path";
            if (IsUnc(path)) return Unc.IsMatch(path) ? null : "adkanit.path";
            if (!Local.IsMatch(path) || path.IndexOf(':', 2) >= 0) return "adkanit.path";
            return null;
        }

        /// <summary>The page's choice. Text keys; empty = it can be applied.</summary>
        public static List<string> Check(AdkanitChoice c, bool shareSealed)
        {
            var problems = new List<string>();
            if (c == null) return problems;
            if (!Modes.Contains(c.Mode)) problems.Add("adkanit.mode");
            var d = CheckPath(c.DropDir);
            if (d != null) problems.Add("adkanit.path");
            else if (CheckPath(c.CompareDir) != null) problems.Add("adkanit.path");
            if (c.Mode == "live" && string.IsNullOrEmpty(c.DropDir)) problems.Add("adkanit.needDrop");
            if (c.Mode == "parity" && string.IsNullOrEmpty(c.CompareDir)) problems.Add("adkanit.needCompare");
            var shares = new[] { ShareOf(c.DropDir), ShareOf(c.CompareDir) }.Where(s => s != null).Select(s => s.Split('\\')[2].ToUpperInvariant()).Distinct().ToList();
            if (shares.Count > 1) problems.Add("adkanit.twoComputers");
            else if (shares.Count == 1 && string.IsNullOrEmpty(c.ShareUser) && !shareSealed) problems.Add("adkanit.shareUser");
            if (!string.IsNullOrEmpty(c.ShareUser) && (c.ShareUser.Length > 104 || c.ShareUser.Any(ch => ch < 32 || "\"/[]:;|=,+*?<>".IndexOf(ch) >= 0))) problems.Add("adkanit.shareUser");
            return problems;
        }

        /// <summary>the one computer of the shares, or null (both local)</summary>
        public static string Share(AdkanitChoice c)
        {
            return ShareOf(c.DropDir) ?? ShareOf(c.CompareDir);
        }

        /// <summary>core.json settings.adkanit (JSON); the account and the password never go there</summary>
        public static string SettingsJson(AdkanitChoice c)
        {
            var b = new StringBuilder("{ \"mode\": " + Json.Quote(Modes.Contains(c.Mode) ? c.Mode : "watch"));
            if (!string.IsNullOrEmpty(c.DropDir)) b.Append(", \"dropDir\": ").Append(Json.Quote(c.DropDir));
            if (!string.IsNullOrEmpty(c.CompareDir)) b.Append(", \"compareDir\": ").Append(Json.Quote(c.CompareDir));
            var share = Share(c);
            if (share != null) b.Append(", \"share\": ").Append(Json.Quote(share));
            return b.Append(" }").ToString();
        }

        // ── the write check: can the service (LocalService) create, rename and delete a file in the folder? ──
        public const int ListDirectory = 0x1, AddFile = 0x2, DeleteChild = 0x40, Delete = 0x10000;

        /// <summary>the groups in LocalService's token (and the service's own SID): an access rule for any of them counts</summary>
        public static List<string> ServiceSids(string serviceSid)
        {
            var l = new List<string> { RootDacl.LocalService.Value, "S-1-1-0", "S-1-5-11", "S-1-5-32-545", "S-1-5-6", "S-1-2-0" };
            if (!string.IsNullOrEmpty(serviceSid) && !l.Contains(serviceSid)) l.Add(serviceSid);
            return l;
        }

        /// <summary>
        /// What the module needs in the drop folder: list it, add a file, and delete it again (rename = delete the old name), either
        /// through "delete subfolders and files" on the folder or "delete" reaching the files. A deny on any of these refuses.
        /// </summary>
        public static bool ServiceCanWrite(IEnumerable<AceFact> aces, IList<string> sids)
        {
            int allow = 0, deny = 0;
            bool fileDelete = false, fileDeny = false;
            foreach (var a in aces.Where(x => sids.Contains(x.Sid)))
            {
                if (!a.InheritOnly) { if (a.Allow) allow |= a.Rights; else deny |= a.Rights; }
                if (a.ToFiles && (a.Rights & Delete) != 0) { if (a.Allow) fileDelete = true; else fileDeny = true; }
            }
            var need = ListDirectory | AddFile;
            if ((allow & need) != need || (deny & (need | DeleteChild)) != 0) return false;
            return ((allow & DeleteChild) != 0) || (fileDelete && !fileDeny);
        }

        public static List<AceFact> ReadAces(string dir)
        {
            var rules = Directory.GetAccessControl(dir, AccessControlSections.Access).GetAccessRules(true, true, typeof(SecurityIdentifier));
            var l = new List<AceFact>();
            foreach (FileSystemAccessRule r in rules)
                l.Add(new AceFact
                {
                    Sid = ((SecurityIdentifier)r.IdentityReference).Value,
                    Allow = r.AccessControlType == AccessControlType.Allow,
                    Rights = (int)r.FileSystemRights,
                    ToFiles = (r.InheritanceFlags & InheritanceFlags.ObjectInherit) != 0,
                    InheritOnly = (r.PropagationFlags & PropagationFlags.InheritOnly) != 0,
                });
            return l;
        }

        static FileSystemAccessRule GrantRule()
        {
            return new FileSystemAccessRule(RootDacl.LocalService, FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow);
        }

        /// <summary>one explicit ACE for LocalService (Modify, to the folder and what is in it); the rest of the folder's DACL stays</summary>
        public static void Grant(string dir)
        {
            var sec = Directory.GetAccessControl(dir, AccessControlSections.Access);
            sec.AddAccessRule(GrantRule());
            Directory.SetAccessControl(dir, sec);
        }

        /// <summary>exactly the ACE Grant added, nothing else</summary>
        public static void Revoke(string dir)
        {
            if (!Directory.Exists(dir)) return;
            var sec = Directory.GetAccessControl(dir, AccessControlSections.Access);
            sec.RemoveAccessRuleSpecific(GrantRule());
            Directory.SetAccessControl(dir, sec);
        }
    }

    /// <summary>
    /// A share's account (secrets\adkanit-share.bin, DPAPI, the same box as the WhatsApp key). The service runs as LocalService, which
    /// reaches another computer with no account at all, so the host connects the share itself with this account (WNetAddConnection2,
    /// no drive letter): the connection belongs to the service's logon session, and the module, a child of the service, writes through it.
    /// </summary>
    public static class AdkanitShare
    {
        public static string SecretFile(HostOptions o) { return Path.Combine(o.DataDir, "secrets", "adkanit-share.bin"); }

        public static bool Sealed(HostOptions o) { return File.Exists(SecretFile(o)); }

        public static void Seal(HostOptions o, ISecretBox box, string share, string user, SecureString password)
        {
            var f = SecretFile(o);
            if (ConfigFile.ForbiddenRoot != null && HostOptions.Inside(f, ConfigFile.ForbiddenRoot)) throw new InvalidOperationException("the secret may not go under the program folder");
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            var plain = Encoding.UTF8.GetBytes("{\"share\":" + Json.Quote(share) + ",\"user\":" + Json.Quote(user) + ",\"password\":" + Json.Quote(Plain(password)) + "}");
            try { File.WriteAllBytes(f, box.Protect(plain)); }
            finally { Array.Clear(plain, 0, plain.Length); }
        }

        /// <summary>share, user, password; null when nothing is sealed</summary>
        public static string[] Load(HostOptions o, ISecretBox box)
        {
            var f = SecretFile(o);
            if (!File.Exists(f)) return null;
            var j = Json.ParseObject(Encoding.UTF8.GetString(box.Unprotect(File.ReadAllBytes(f))));
            return new[] { Json.Str(j, "share"), Json.Str(j, "user"), Json.Str(j, "password") };
        }

        public static void Remove(HostOptions o)
        {
            var f = SecretFile(o);
            if (File.Exists(f)) File.Delete(f);
        }

        public static string Plain(SecureString s)
        {
            if (s == null) return "";
            var p = IntPtr.Zero;
            try
            {
                p = Marshal.SecureStringToGlobalAllocUnicode(s);
                return Marshal.PtrToStringUni(p);
            }
            finally
            {
                if (p != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(p);
            }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        sealed class NetResource
        {
            public int Scope;
            public int Type = 1; // RESOURCETYPE_DISK
            public int DisplayType;
            public int Usage;
            public string LocalName;
            public string RemoteName;
            public string Comment;
            public string Provider;
        }

        [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
        static extern int WNetAddConnection2(NetResource res, string password, string user, int flags);
        [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
        static extern int WNetCancelConnection2(string name, int flags, bool force);

        /// <summary>
        /// Connect (no drive letter). 0 = connected now; 1219 = this logon session already has a connection to that computer (kept and
        /// used as it is); any other number throws, with Windows' own words.
        /// </summary>
        public static int Connect(string share, string user, string password)
        {
            var r = WNetAddConnection2(new NetResource { RemoteName = share }, password, string.IsNullOrEmpty(user) ? null : user, 0);
            if (r == 0 || r == 1219) return r;
            throw new Win32Exception(r);
        }

        public static void Disconnect(string share)
        {
            WNetCancelConnection2(share, 0, true);
        }

        /// <summary>a file written, renamed and deleted in the folder by whoever runs this (the setup's "בדיקה"); null = it worked</summary>
        public static string ProbeWrite(string dir)
        {
            try
            {
                if (!Directory.Exists(dir)) return "missing";
                var f = Path.Combine(dir, ".gf-probe-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                File.WriteAllText(f, "GOLD FLOW Server write check\r\n");
                File.Move(f, f + ".r");
                File.Delete(f + ".r");
                return null;
            }
            catch (Exception e)
            {
                return e.GetBaseException().Message;
            }
        }
    }
}
