using System.IO;
using System.Text;

namespace GoldFlow.Server
{
    /// <summary>
    /// Config is written only here (UTF-8 without a BOM) or by Node, never by PowerShell (docs/specs/gold-flow-server.md §11: on
    /// GOLD-SERVER on 1.12.2026, PS 5.1 `Set-Content -Encoding UTF8` wrote config.json with a BOM and JSON.parse crashed). Every reader
    /// strips leading BOMs anyway, and the start check flags a config file that has one.
    /// </summary>
    public static class ConfigFile
    {
        public static readonly Encoding Utf8NoBom = new UTF8Encoding(false, true);

        /// <summary>The program folder (an MSIX package folder is read-only): set at start, and no config is ever written under it.</summary>
        public static string ForbiddenRoot;

        public static bool HasBom(byte[] bytes)
        {
            return bytes != null && bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF;
        }

        public static string StripBom(string text)
        {
            if (text == null) return null;
            var i = 0;
            while (i < text.Length && text[i] == '﻿') i++;
            return i == 0 ? text : text.Substring(i);
        }

        /// <summary>Write the text as UTF-8 without a BOM, whole: a temp file, then a replace, so a crash never leaves half a file.</summary>
        public static void Write(string path, string text)
        {
            if (ForbiddenRoot != null && HostOptions.Inside(path, ForbiddenRoot))
                throw new System.InvalidOperationException(path + " is inside the program folder " + ForbiddenRoot + ": nothing is written there");
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var tmp = path + ".tmp";
            File.WriteAllBytes(tmp, Utf8NoBom.GetBytes(StripBom(text)));
            if (File.Exists(path)) File.Replace(tmp, path, null);
            else File.Move(tmp, path);
        }

        /// <summary>Read a config file's text, without its BOMs.</summary>
        public static string Read(string path)
        {
            var bytes = File.ReadAllBytes(path);
            return StripBom(new UTF8Encoding(false, false).GetString(bytes));
        }
    }
}
