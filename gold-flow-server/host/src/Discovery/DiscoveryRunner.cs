using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;

namespace GoldFlow.Server.Discovery
{
    /// <summary>What the config says about discovery: read from core.json at every tick, so a change of roles takes effect without a restart.</summary>
    public sealed class DiscoveryConfig
    {
        /// <summary>a printing role is ticked (its modules bring "printers"). Without it, nothing below runs: not at start, not hourly, not on a button.</summary>
        public bool PrintingRole;
        /// <summary>"לחפש מדפסות גם ברשת", unticked by default (settings.printers.network)</summary>
        public bool Network;

        public static DiscoveryConfig From(Dictionary<string, object> core)
        {
            var c = new DiscoveryConfig();
            if (core == null) return c;
            c.PrintingRole = Json.Strings(core, "modules").Contains("printers");
            var p = Json.Obj(Json.Obj(core, "settings"), "printers");
            object n;
            c.Network = c.PrintingRole && p != null && p.TryGetValue("network", out n) && n is bool && (bool)n;
            return c;
        }
    }

    /// <summary>
    /// Printer discovery's schedule (docs/specs/gold-flow-server.md §4), two separate ticks:
    ///   • TickLocal: WMI + user profiles, once at start and then every hour;
    ///   • TickNetwork: only with the opt-in, once at start and then every hour;
    ///   • RunNow ("חפש עכשיו", the site's rediscover command): the local list now, the network scan in the background when opted in.
    /// Each result goes to the site with POST /api/server/discovery (the server token only). Discovery never changes anything on this
    /// computer or on a printer. The log carries counts only, never names, users or addresses.
    /// </summary>
    public sealed class DiscoveryRunner
    {
        public static readonly TimeSpan Every = TimeSpan.FromHours(1);
        public static readonly TimeSpan RetryAfterFailure = TimeSpan.FromMinutes(5);

        readonly Func<DateTimeOffset> now;
        readonly Func<DiscoveryConfig> config;
        readonly Func<LocalFacts> localFacts;
        readonly Func<IList<string>> targets;
        readonly NetworkProbes probes;
        /// <summary>(body) → the site's HTTP status (0: no connection)</summary>
        readonly Func<string, int> post;
        readonly Action<string, string> log;
        DateTimeOffset nextLocal = DateTimeOffset.MinValue;
        DateTimeOffset nextNetwork = DateTimeOffset.MinValue;
        int localBusy, networkBusy;
        volatile bool stopped;

        public volatile string State = "idle";
        public int LocalCount, NetworkCount;
        public int PostedLocal, PostedNetwork;

        public DiscoveryRunner(Func<DateTimeOffset> now, Func<DiscoveryConfig> config, Func<LocalFacts> localFacts, Func<IList<string>> targets, NetworkProbes probes, Func<string, int> post, Action<string, string> log)
        {
            this.now = now;
            this.config = config;
            this.localFacts = localFacts;
            this.targets = targets;
            this.probes = probes;
            this.post = post;
            this.log = log;
        }

        /// <summary>revoked or refused: nothing more runs</summary>
        public void Stop() { stopped = true; State = "stopped"; }

        public static string Body(string part, DateTimeOffset at, bool networkOn, IEnumerable<PrinterFinding> found)
        {
            return "{\"kind\":\"printers\",\"part\":" + Json.Quote(part) + ",\"at\":" + Json.Quote(at.ToUniversalTime().ToString("o", CultureInfo.InvariantCulture)) +
                ",\"networkOn\":" + (networkOn ? "true" : "false") + ",\"printers\":[" + string.Join(",", found.Select(f => f.ToJson())) + "]}";
        }

        /// <summary>The local list, when it is due. Returns true when it ran.</summary>
        public bool TickLocal(bool force = false)
        {
            if (stopped) return false;
            var cfg = config();
            if (!cfg.PrintingRole) { State = "off"; return false; }
            if (!force && now() < nextLocal) return false;
            if (Interlocked.Exchange(ref localBusy, 1) == 1) return false;
            try
            {
                var found = LocalPrinters.Build(localFacts());
                LocalCount = found.Count;
                var status = post(Body("local", now(), cfg.Network, found));
                return Done("local", status, found.Count, found.Count(f => f.SeenOnlyBy.Length > 0), ref nextLocal, ref PostedLocal);
            }
            catch (Exception e)
            {
                nextLocal = now() + RetryAfterFailure;
                State = "error";
                log("DISCOVERY_FAILED", "local printers: " + e.GetType().Name);
                return false;
            }
            finally
            {
                Interlocked.Exchange(ref localBusy, 0);
            }
        }

        /// <summary>The network scan, when opted in and due. Returns true when it ran.</summary>
        public bool TickNetwork(bool force = false)
        {
            if (stopped) return false;
            var cfg = config();
            if (!cfg.PrintingRole || !cfg.Network) return false;
            if (!force && now() < nextNetwork) return false;
            if (Interlocked.Exchange(ref networkBusy, 1) == 1) return false;
            try
            {
                var list = targets();
                var found = NetworkPrinters.Scan(list, probes, () => stopped);
                NetworkCount = found.Count;
                var status = post(Body("network", now(), true, found));
                return Done("network", status, found.Count, 0, ref nextNetwork, ref PostedNetwork);
            }
            catch (Exception e)
            {
                nextNetwork = now() + RetryAfterFailure;
                State = "error";
                log("DISCOVERY_FAILED", "network printers: " + e.GetType().Name);
                return false;
            }
            finally
            {
                Interlocked.Exchange(ref networkBusy, 0);
            }
        }

        bool Done(string part, int status, int count, int perUser, ref DateTimeOffset next, ref int posted)
        {
            if (status == 200)
            {
                next = now() + Every;
                posted++;
                State = "running";
                log("DISCOVERY", part + ": " + count + " printers sent" + (perUser > 0 ? " (" + perUser + " seen only by a user)" : ""));
                return true;
            }
            if (status == 403)
            {
                // the site does not accept discovery from this computer (no printing role there): stop, say so once
                stopped = true;
                State = "refused";
                log("DISCOVERY_REFUSED", "the site refused discovery: no printing role for this computer; discovery stops until the next start");
                return false;
            }
            next = now() + RetryAfterFailure;
            State = "error";
            log("DISCOVERY_FAILED", part + ": the site answered " + status + "; tried again in " + (int)RetryAfterFailure.TotalMinutes + " minutes");
            return false;
        }

        /// <summary>
        /// "חפש עכשיו": the local list now, the network scan in the background (a minute at most) when opted in.
        /// null = this computer has no printing role, so nothing ran. Otherwise the answer for the site's command result.
        /// </summary>
        public string RunNow()
        {
            var cfg = config();
            if (!cfg.PrintingRole || stopped) return null;
            TickLocal(true);
            var network = "off";
            if (cfg.Network)
            {
                network = "started";
                new Thread(() => TickNetwork(true)) { IsBackground = true }.Start();
            }
            return "{\"local\":" + LocalCount.ToString(CultureInfo.InvariantCulture) + ",\"network\":" + Json.Quote(network) + "}";
        }
    }
}
