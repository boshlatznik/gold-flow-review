using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The local backup copy in GOLD FLOW Server (stage 24, plan item 9, the owner 13.12.2026: "להכניס לתוכנת השרת"). It replaces
    /// public/backup/gold-flow-backup.ps1, installed once by hand on GOLD SERVER, whose copy there aged without anyone seeing it.
    ///   • the read-only GitHub token (a fine-grained token, Actions: Read on the backup's repository) is typed in the setup, sealed with
    ///     DPAPI for this computer (secrets\backup.bin, under the data root, never the program folder), and handed by the host to the
    ///     backup module only, in memory (HostRuntime.StartCore). Never in core.json, setup.json, a log or hello.
    ///   • "this computer keeps the plant's backup copy" (live): settings.backup.mode = live, from the setup, no editing of core.json.
    ///     watch (unticked) = the module copies and compares, the old script stays the plant's copy.
    ///   • 14 days kept by default (as the old script), a keepDays set before is kept.
    ///   • the copies are in the data folder (…\data\backup): the 8B line (AtRest.cs) is about that drive.
    /// </summary>
    public static class BackupToken
    {
        public const string Module = "backup";
        public const int KeepDays = 14;
        /// <summary>the newest verified copy older than this (by its day label) is red: the site's rule too (incidents localBackup)</summary>
        public const int StaleHours = 36;
        /// <summary>the same rule as the module's (app/src/modules/backup.mjs): GitHub's tokens are letters, digits and _</summary>
        public static readonly Regex Rule = new Regex("^[A-Za-z0-9_]{20,255}$");
        /// <summary>where a person makes the token: GitHub's page for a new fine-grained token</summary>
        public const string NewTokenUrl = "https://github.com/settings/personal-access-tokens/new";

        public static bool Valid(string token) { return token != null && Rule.IsMatch(token); }

        public static string SecretFile(HostOptions o) { return Path.Combine(o.DataDir, "secrets", "backup.bin"); }

        public static bool Sealed(HostOptions o) { return File.Exists(SecretFile(o)); }

        /// <summary>the value the module gets: {"token":…}</summary>
        public static string Value(string token) { return "{\"token\":" + Json.Quote(token) + "}"; }

        public static void Seal(HostOptions o, ISecretBox box, string token)
        {
            if (!Valid(token)) throw new ArgumentException("not a GitHub token");
            var f = SecretFile(o);
            if (ConfigFile.ForbiddenRoot != null && HostOptions.Inside(f, ConfigFile.ForbiddenRoot)) throw new InvalidOperationException("the secret may not go under the program folder");
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            File.WriteAllBytes(f, box.Protect(Encoding.UTF8.GetBytes(Value(token))));
        }

        /// <summary>the sealed value, or null when there is none</summary>
        public static string Load(HostOptions o, ISecretBox box)
        {
            var f = SecretFile(o);
            if (!File.Exists(f)) return null;
            return Encoding.UTF8.GetString(box.Unprotect(File.ReadAllBytes(f)));
        }

        public static void Remove(HostOptions o)
        {
            var f = SecretFile(o);
            if (File.Exists(f)) File.Delete(f);
        }

        /// <summary>
        /// core.json's settings.backup: what was there before (a compareDir, a keepDays set by hand) with the mode from the setup, and
        /// 14 days when nothing said otherwise. The setup owns the mode; nothing else of the old object is dropped.
        /// </summary>
        public static Dictionary<string, object> Settings(Dictionary<string, object> before, bool live)
        {
            var s = new Dictionary<string, object>();
            if (before != null) foreach (var kv in before) s[kv.Key] = kv.Value;
            s["mode"] = live ? "live" : "watch";
            if (!(s.ContainsKey("keepDays") && s["keepDays"] is double)) s["keepDays"] = (double)KeepDays;
            return s;
        }

        /// <summary>
        /// The age in hours of a copy by its day label (the cloud backup runs at 23:30 and names the day after it): the label's midnight
        /// less half an hour, as the site counts it (ops-center backupAgeMin). null when there is no copy or the label is not a day.
        /// </summary>
        public static double? AgeHours(string latestDay, DateTime now)
        {
            DateTime d;
            if (string.IsNullOrEmpty(latestDay) || !DateTime.TryParseExact(latestDay, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out d)) return null;
            return Math.Max(0, (now - d.AddMinutes(-30)).TotalHours);
        }
    }
}
