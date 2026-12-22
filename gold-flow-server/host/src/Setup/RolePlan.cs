using System;
using System.Collections.Generic;
using System.Linq;

namespace GoldFlow.Server.Setup
{
    /// <summary>One drive as the setup sees it.</summary>
    public sealed class DriveFact
    {
        /// <summary>"D:\"</summary>
        public string Root;
        public bool Fixed;
        public bool System;
        public long FreeBytes;
    }

    /// <summary>What this computer has, for the roles' requirements. Read once by the setup (MachineFacts.Read); fakes in the tests.</summary>
    public sealed class MachineFacts
    {
        public int Printers;
        public List<DriveFact> Drives = new List<DriveFact>();
        /// <summary>Hashavshevet on this computer (Erp/ErpProbe.cs, read only); null when it could not be read</summary>
        public Erp.ErpFacts Erp;
        /// <summary>Windows build, memory and wsl.exe, for the CI runner role (CiRunner.cs); null when not read</summary>
        public CiFacts Ci;

        public const long Gb = 1024L * 1024 * 1024;
    }

    /// <summary>
    /// The rules of the roles page (docs/specs/gold-flow-server.md §1):
    ///   • the pairing code's kind fixes what is offered: a supplier code offers only "external supplier printing", a plant code never;
    ///   • a role whose requirement this computer does not meet is shown with the reason and cannot be ticked;
    ///   • the site's profile only pre-ticks; the person installing can untick any role or tick any role that is offered and met;
    ///   • only the ticked roles' modules are enabled (core.json), and a supplier computer never gets a module outside its list.
    /// </summary>
    public static class RolePlan
    {
        public static bool Offered(RoleInfo role, string kind)
        {
            return role != null && role.Kind == (kind == "supplier" ? "supplier" : "plant");
        }

        /// <summary>
        /// Shown on the roles page: offered for the code's kind and, for a vendor-only role (the CI runner), named by the site's profile
        /// (pre-ticked or left off). A customer's plant never sees it.
        /// </summary>
        public static bool Shown(RoleInfo role, string kind, string profile)
        {
            if (!Offered(role, kind)) return false;
            return !role.VendorOnly || Catalog.ProfileRoles(profile).Contains(role.Id) || Catalog.ProfileOffRoles(profile).Contains(role.Id);
        }

        /// <summary>The text keys of what is missing for the role on this computer (empty = it can be ticked).</summary>
        public static List<string> Unmet(RoleInfo role, string kind, MachineFacts facts)
        {
            var why = new List<string>();
            if (role == null) { why.Add("req.unknown"); return why; }
            if (!Offered(role, kind)) why.Add(role.Kind == "supplier" ? "req.supplierCodeOnly" : "req.plantCodeOnly");
            if (!role.Available) why.Add("req.notInThisVersion");
            if (role.Id == "main" && !facts.Drives.Any(d => d.Fixed && d.FreeBytes >= Catalog.MainFreeGb * MachineFacts.Gb)) why.Add("req.mainDisk");
            if (role.Printing && facts.Printers < 1) why.Add("req.printer");
            // "מחבר חשבשבת" (§1): Hashavshevet installed here, and its SQL instance running. The account is the role's own page.
            if (role.Id == "erp")
            {
                if (facts.Erp == null || !facts.Erp.Installed) why.Add("req.erpMissing");
                else if (!facts.Erp.SqlRunning) why.Add("req.erpSql");
            }
            // "מריץ בדיקות (CI)": WSL2 (Windows build 19041+), memory and room on the system drive for the distro
            if (role.Id == CiRunner.Role) why.AddRange(CiRunner.Unmet(facts.Ci, facts.Drives));
            return why;
        }

        /// <summary>
        /// The roles ticked before the person changes anything: the profile's, where offered and met. A role the profile leaves off
        /// (Catalog.ProfileOffRoles: on MAIN SERVER the Hashavshevet connector) is never among them, whatever roles.json says.
        /// </summary>
        public static List<string> PreTicked(string profile, string kind, MachineFacts facts)
        {
            var off = Catalog.ProfileOffRoles(profile);
            return Catalog.ProfileRoles(profile).Where(id => !off.Contains(id) && Unmet(Catalog.Role(id), kind, facts).Count == 0).ToList();
        }

        /// <summary>The role belongs to this computer by its profile but is left off by default: the roles page says so under it.</summary>
        public static bool OffByProfile(string profile, string roleId)
        {
            return Catalog.ProfileOffRoles(profile).Contains(roleId);
        }

        /// <summary>The problems with a choice of roles (text keys with the role id), empty when it can be applied.</summary>
        public static List<string> Check(IEnumerable<string> roles, string kind, MachineFacts facts)
        {
            var problems = new List<string>();
            var list = roles.Distinct().ToList();
            if (list.Count == 0) problems.Add("roles.none");
            foreach (var id in list)
            {
                var role = Catalog.Role(id);
                foreach (var key in Unmet(role, kind, facts)) problems.Add(key + ":" + id);
            }
            return problems;
        }

        /// <summary>A choice that can never be right, whatever the code: checked before the code is used up.</summary>
        public static string CheckBeforePairing(IEnumerable<string> roles)
        {
            var list = roles.Distinct().ToList();
            if (list.Count == 0) return "roles.none";
            if (list.Any(id => Catalog.Role(id) == null)) return "req.unknown";
            if (list.Contains("supplier-print") && list.Count > 1) return "roles.supplierAlone";
            return null;
        }

        /// <summary>The modules of the ticked roles, in a stable order, and for a supplier only its own modules.</summary>
        public static List<string> Modules(IEnumerable<string> roles, string kind)
        {
            var mods = new List<string>();
            foreach (var role in Catalog.Roles)
            {
                if (!roles.Contains(role.Id) || !Offered(role, kind)) continue;
                foreach (var m in role.Modules) if (!mods.Contains(m)) mods.Add(m);
            }
            if (kind == "supplier") mods = mods.Where(m => Catalog.SupplierModules.Contains(m)).ToList();
            else mods = mods.Where(m => m != "supplier-print").ToList();
            return mods;
        }

        /// <summary>
        /// The modules core.json's roles bring in this version that its "modules" list lacks (16.12: lumen joined "attendance" in 0.26.0,
        /// and a computer set up before never got it, since core.json is written only by the setup and a role change). Additions only:
        /// a module the setup added by a tick (offline, time) or one a role no longer brings is never removed here.
        /// </summary>
        public static List<string> MissingModules(Dictionary<string, object> cfg)
        {
            if (cfg == null) return new List<string>();
            var have = Json.Strings(cfg, "modules");
            var kind = Json.Str(cfg, "kind") ?? "plant";
            return Modules(Json.Strings(cfg, "roles"), kind).Where(m => !have.Contains(m)).ToList();
        }

        /// <summary>core.json's text with the missing modules added, or null when nothing is missing (the file is then left as it is)</summary>
        public static string WithRoleModules(string coreJson, out List<string> added)
        {
            var cfg = Json.ParseObject(coreJson);
            added = MissingModules(cfg);
            if (added.Count == 0) return null;
            object v;
            var mods = cfg.TryGetValue("modules", out v) && v is List<object> ? (List<object>)v : new List<object>();
            foreach (var m in added) mods.Add(m);
            cfg["modules"] = mods;
            return Json.Write(cfg) + "\n";
        }

        public static bool KeepsData(IEnumerable<string> roles)
        {
            return roles.Any(id => { var r = Catalog.Role(id); return r != null && r.KeepsData; });
        }

        public static bool Printing(IEnumerable<string> roles)
        {
            return roles.Any(id => { var r = Catalog.Role(id); return r != null && r.Printing; });
        }

        /// <summary>"print,whatsapp" → the ids, trimmed, lower case.</summary>
        public static List<string> ParseList(string csv)
        {
            return (csv ?? "").Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim().ToLowerInvariant()).Distinct().ToList();
        }
    }
}
