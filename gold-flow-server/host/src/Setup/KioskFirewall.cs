using System;
using System.Collections.Generic;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The firewall rule of the entrance clock page (role "kiosk", the owner 13.12.2026: the attendance QR moves from the XP's
    /// GoldFlowKiosk.exe into GOLD FLOW Server; app/src/kiosk-page.mjs). On only while the role is ticked on a plant computer: inbound TCP
    /// on the page's port only (8788, beside the offline page's 8787), from the local subnet only, for the service's node.exe only, on
    /// domain and private networks only. Unticked removes it. Nothing else is touched. The same shape as OfflineFirewall.
    /// </summary>
    public static class KioskFirewall
    {
        public const string RuleName = "GOLD FLOW Server entrance clock";
        public const int Port = 8788;

        public static bool On(IEnumerable<string> roles, string kind)
        {
            return kind == "plant" && RolePlan.Modules(roles, kind).Contains("kiosk");
        }

        public static FirewallRule Rule(HostOptions o)
        {
            return new FirewallRule
            {
                Name = RuleName,
                Description = "GOLD FLOW Server: the entrance clock's QR page, local network only (role kiosk)",
                Port = Port,
                Program = o.NodePath,
                RemoteAddresses = "LocalSubnet",
                Profiles = 1 | 2,
            };
        }

        /// <summary>the rule on or off. Text keys of what was done, for the setup's progress</summary>
        public static List<string> Apply(HostOptions o, bool on, IFirewall fw)
        {
            var done = new List<string>();
            if (on)
            {
                fw.Set(Rule(o));
                done.Add("kiosk.ruleOn");
            }
            else if (fw.Exists(RuleName))
            {
                fw.Remove(RuleName);
                done.Add("kiosk.ruleOff");
            }
            return done;
        }
    }
}
