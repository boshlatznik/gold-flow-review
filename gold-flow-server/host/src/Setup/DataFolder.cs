using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The data folder (docs/specs/gold-flow-server.md §1, gold-server-host.md: D: up to 100 GB). The default is the largest fixed drive
    /// that is not the system drive, "&lt;X&gt;:\GoldFlowServer"; with none, the data stays under %ProgramData%\GOLD FLOW Server\data.
    /// Never under the install folder: an MSIX package folder is read-only, and nothing of ours is written there (the owner 1.12).
    /// </summary>
    public static class DataFolder
    {
        public const string FolderName = "GoldFlowServer";

        public static string Default(IList<DriveFact> drives, string programDataRoot)
        {
            var best = drives.Where(d => d.Fixed && !d.System).OrderByDescending(d => d.FreeBytes).FirstOrDefault();
            return best != null ? best.Root.TrimEnd('\\', '/') + "\\" + FolderName : Path.Combine(programDataRoot, "data");
        }

        /// <summary>A text key when the folder cannot be the data folder, or null.</summary>
        public static string Validate(string path, IList<DriveFact> drives, string installDir, string windowsDir)
        {
            if (string.IsNullOrWhiteSpace(path)) return "data.empty";
            if (path.StartsWith(@"\\", StringComparison.Ordinal) || path.StartsWith("//", StringComparison.Ordinal)) return "data.notLocal";
            if (path.Length < 3 || path[1] != ':' || (path[2] != '\\' && path[2] != '/') || !char.IsLetter(path[0])) return "data.notLocal";
            if (path.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || path.IndexOf('*') >= 0 || path.IndexOf('?') >= 0 || path.IndexOf(':', 2) >= 0) return "data.notLocal";
            var full = Norm(path);
            var root = full.Substring(0, 3);
            if (full.Length <= 3) return "data.driveRoot";
            var drive = drives.FirstOrDefault(d => string.Equals(Norm(d.Root).Substring(0, 3), root, StringComparison.OrdinalIgnoreCase));
            if (drive == null) return "data.noDrive";
            if (!drive.Fixed) return "data.notFixed";
            if (Under(full, installDir) || full.IndexOf(@"\WindowsApps", StringComparison.OrdinalIgnoreCase) >= 0) return "data.underInstall";
            if (Under(full, windowsDir) || Under(full, Path.Combine(root, "Program Files")) || Under(full, Path.Combine(root, "Program Files (x86)"))) return "data.system";
            return null;
        }

        public static string CheckCap(int capGb)
        {
            return capGb < 1 || capGb > Catalog.DataCapGb ? "data.cap" : null;
        }

        public static string Norm(string path)
        {
            var p = path.Replace('/', '\\');
            while (p.Length > 3 && p.EndsWith("\\", StringComparison.Ordinal)) p = p.Substring(0, p.Length - 1);
            // collapse ".." so "D:\GoldFlowServer\..\Windows" cannot pass for something else
            var parts = new List<string>();
            foreach (var seg in p.Substring(3).Split('\\'))
            {
                if (seg == "" || seg == ".") continue;
                if (seg == "..") { if (parts.Count > 0) parts.RemoveAt(parts.Count - 1); continue; }
                parts.Add(seg);
            }
            return char.ToUpperInvariant(p[0]) + @":\" + string.Join("\\", parts);
        }

        /// <summary>path is dir or inside it (case-insensitive, Windows paths)</summary>
        public static bool Under(string path, string dir)
        {
            if (string.IsNullOrEmpty(dir) || dir.Length < 3 || dir[1] != ':') return false;
            var a = Norm(path);
            var b = Norm(dir);
            return string.Equals(a, b, StringComparison.OrdinalIgnoreCase) || a.StartsWith(b.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
        }
    }

    /// <summary>The pairing code exactly as the site reads it (src/lib/mes/rules/gold-server.ts normalizeServerCode): 8 Crockford base32.</summary>
    public static class PairCode
    {
        public const string Crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

        /// <summary>O→0, I/L→1, no spaces or dashes; not 8 characters of the alphabet: null (no guessing)</summary>
        public static string Normalize(string input)
        {
            if (input == null) return null;
            var raw = input.ToUpperInvariant().Replace(" ", "").Replace("\t", "").Replace("-", "").Replace('O', '0').Replace('I', '1').Replace('L', '1');
            if (raw.Length != 8 || raw.Any(c => Crockford.IndexOf(c) < 0)) return null;
            return raw;
        }

        public static string Format(string raw)
        {
            return raw.Substring(0, 4) + "-" + raw.Substring(4, 4);
        }
    }
}
