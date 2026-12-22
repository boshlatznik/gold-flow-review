using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;

namespace GoldFlow.Server.Setup
{
    /// <summary>One role of the roles page (roles.json): a checkbox, one plain line, what it needs, and the modules it turns on.</summary>
    public sealed class RoleInfo
    {
        public string Id;
        /// <summary>"plant" or "supplier": the pairing code's kind fixes which roles are offered at all</summary>
        public string Kind;
        /// <summary>false: shown with the reason, never tickable in this version (Hashavshevet: each part is its own stage with the owner's yes)</summary>
        public bool Available;
        public bool KeepsData;
        public bool Printing;
        /// <summary>offered only where the site's profile names it (profiles or profilesOff): the CI runner is Gold Letter's own, never a customer's</summary>
        public bool VendorOnly;
        public List<string> Modules = new List<string>();
        public Dictionary<string, string> Name = new Dictionary<string, string>();
        public Dictionary<string, string> Line = new Dictionary<string, string>();
        public Dictionary<string, string> Needs = new Dictionary<string, string>();
    }

    /// <summary>
    /// The texts and the roles of the setup, embedded in the exe (roles.json, strings.json): nothing is read from the install folder at
    /// run time but the exe itself, and a Node test holds the files equal to the site's rules and complete in Hebrew and English.
    /// </summary>
    public static class Catalog
    {
        static List<RoleInfo> roles;
        static Dictionary<string, List<string>> profiles, profilesOff;
        static Dictionary<string, Dictionary<string, string>> strings;
        static List<string> supplierModules;
        static int capGb, mainFreeGb;

        public static string Resource(string name)
        {
            var asm = typeof(Catalog).Assembly;
            using (var s = asm.GetManifestResourceStream(name))
            {
                if (s == null) throw new InvalidOperationException("embedded resource " + name + " is missing from " + asm.GetName().Name);
                using (var r = new StreamReader(s, ConfigFile.Utf8NoBom)) return ConfigFile.StripBom(r.ReadToEnd());
            }
        }

        static void Load()
        {
            if (roles != null) return;
            var doc = Json.ParseObject(Resource("roles.json"));
            var list = new List<RoleInfo>();
            foreach (var x in (List<object>)doc["roles"])
            {
                var o = (Dictionary<string, object>)x;
                list.Add(new RoleInfo
                {
                    Id = Json.Str(o, "id"),
                    Kind = Json.Str(o, "kind"),
                    Available = (bool)o["available"],
                    KeepsData = (bool)o["keepsData"],
                    Printing = (bool)o["printing"],
                    VendorOnly = o.ContainsKey("vendorOnly") && (bool)o["vendorOnly"],
                    Modules = Json.Strings(o, "modules"),
                    Name = Texts(Json.Obj(o, "name")),
                    Line = Texts(Json.Obj(o, "line")),
                    Needs = Texts(Json.Obj(o, "needs")),
                });
            }
            var p = new Dictionary<string, List<string>>();
            foreach (var kv in Json.Obj(doc, "profiles")) p[kv.Key] = ((List<object>)kv.Value).Cast<string>().ToList();
            var off = new Dictionary<string, List<string>>();
            foreach (var kv in Json.Obj(doc, "profilesOff") ?? new Dictionary<string, object>()) off[kv.Key] = ((List<object>)kv.Value).Cast<string>().ToList();
            supplierModules = Json.Strings(doc, "supplierModules");
            capGb = Convert.ToInt32(doc["dataCapGb"], CultureInfo.InvariantCulture);
            mainFreeGb = Convert.ToInt32(doc["mainFreeGb"], CultureInfo.InvariantCulture);
            var s = new Dictionary<string, Dictionary<string, string>>();
            foreach (var kv in Json.ParseObject(Resource("strings.json")))
            {
                if (kv.Key == "comment") continue;
                s[kv.Key] = Texts((Dictionary<string, object>)kv.Value);
            }
            profiles = p;
            profilesOff = off;
            strings = s;
            roles = list;
        }

        static Dictionary<string, string> Texts(Dictionary<string, object> o)
        {
            var d = new Dictionary<string, string>();
            if (o != null) foreach (var kv in o) d[kv.Key] = kv.Value as string;
            return d;
        }

        public static IList<RoleInfo> Roles { get { Load(); return roles; } }
        public static RoleInfo Role(string id) { return Roles.FirstOrDefault(r => r.Id == id); }
        public static IList<string> SupplierModules { get { Load(); return supplierModules; } }
        /// <summary>the data folder's cap (spec: D: up to 100 GB)</summary>
        public static int DataCapGb { get { Load(); return capGb; } }
        /// <summary>free space the main server role needs: the cap plus a 10 GB guard</summary>
        public static int MainFreeGb { get { Load(); return mainFreeGb; } }

        /// <summary>the site's profile names (roles.json "profiles")</summary>
        public static IList<string> ProfileNames() { Load(); return profiles.Keys.ToList(); }

        public static IList<string> ProfileRoles(string profile)
        {
            Load();
            List<string> r;
            return profile != null && profiles.TryGetValue(profile, out r) ? r : new List<string>();
        }

        /// <summary>
        /// The roles the profile shows as this computer's but leaves off (stage 11): offered, tickable where met, never pre-ticked.
        /// main-server: the Hashavshevet connector, until its stages go live (spec §10 "MAIN SERVER (stage 11)").
        /// </summary>
        public static IList<string> ProfileOffRoles(string profile)
        {
            Load();
            List<string> r;
            return profile != null && profilesOff.TryGetValue(profile, out r) ? r : new List<string>();
        }

        public static IEnumerable<string> StringKeys { get { Load(); return strings.Keys; } }

        public static string Text(string key, string lang)
        {
            Load();
            Dictionary<string, string> t;
            if (!strings.TryGetValue(key, out t)) return key;
            string v;
            if (t.TryGetValue(lang ?? "he", out v) && !string.IsNullOrEmpty(v)) return v;
            return t.TryGetValue("en", out v) ? v : key;
        }

        public static string Pick(Dictionary<string, string> texts, string lang)
        {
            string v;
            if (texts != null && texts.TryGetValue(lang ?? "he", out v) && !string.IsNullOrEmpty(v)) return v;
            return texts != null && texts.TryGetValue("en", out v) ? v : "";
        }
    }

    /// <summary>The setup's language (he or en) and its texts. Hebrew is the default; the screens are right-to-left in Hebrew.</summary>
    public static class T
    {
        public static string Lang = "he";

        public static bool Rtl { get { return Lang == "he"; } }

        public static string NormalizeLang(string lang)
        {
            return string.Equals(lang, "en", StringComparison.OrdinalIgnoreCase) ? "en" : string.Equals(lang, "he", StringComparison.OrdinalIgnoreCase) ? "he" : null;
        }

        /// <summary>The default: Hebrew when Windows shows Hebrew, else English.</summary>
        public static string FromWindows()
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "he" ? "he" : "en";
        }

        public static string S(string key, params object[] args)
        {
            var t = Catalog.Text(key, Lang);
            return args == null || args.Length == 0 ? t : string.Format(CultureInfo.InvariantCulture, t, args);
        }
    }
}
