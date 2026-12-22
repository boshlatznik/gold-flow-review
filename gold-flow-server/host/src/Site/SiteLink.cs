using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Site
{
    /// <summary>One answer from the site: the HTTP status and the JSON body.</summary>
    public sealed class SiteAnswer
    {
        public int Status;
        public Dictionary<string, object> Body;
        public DateTimeOffset? Date;
    }

    /// <summary>
    /// The connection to the site (docs/specs/gold-flow-server.md §3, §7): the host, not the Node core, holds it, because the device key
    /// is a non-exportable machine key in Windows CNG that only the host can sign with.
    ///   • token: every hour (and at once when the site refuses one), the site's nonce signed with the device key → a 1-hour token kept
    ///     in memory only, also handed to the core for the modules that call the site (never written to a file or a log);
    ///   • hello: the routine one every 15 minutes (the site's "poll", ±15% jitter so servers don't report together; the owner 2.12: "כל דקה
    ///     דיווח זה מוגזם!"), and AT ONCE when the computer's state really changes (a module's state, a red line appearing or clearing, a
    ///     release applied or rolled back, the disk going below 10 GB), at most every 20 s. It carries version, roles, modules and their
    ///     states, disk; the answer brings the latest release, which the host applies (§7), and the pending commands. Commands therefore
    ///     wait for the next hello (15 minutes at most): cheaper than a long-poll, which would hold a serverless function open around the
    ///     clock for every server (96 short requests a day instead);
    ///   • commands: only the site's closed list (pin, rollback, selftest, send-logs, rediscover, rotate-key, cutover); each answered with
    ///     command-result; what this version does not do is answered "not in this version", never run;
    ///   • events: update_applied after the health gate passed, rollback, update_refused, selftest — queued until they go out;
    ///   • revoked ("נתק שרת"): the token is refused for good, the host stops every module and says so locally.
    /// All transport goes through Send, so the tests run it against a fake site.
    /// </summary>
    public sealed class SiteLink
    {
        public const int TokenMinutes = 50;

        readonly string serverId;
        readonly Func<string, string, string, SiteAnswer> send;
        readonly Func<byte[], string> sign;
        readonly Func<DateTimeOffset> now;
        readonly Queue<string> events = new Queue<string>();
        string token;
        DateTimeOffset tokenAt;
        DateTimeOffset nextHello = DateTimeOffset.MinValue;

        public int PollSeconds = 900;
        /// <summary>the server's profile as the site has it (hello, 0.24.0), or null</summary>
        public string SiteProfile { get; private set; }

        /// <summary>no two hellos closer than this, even when the state keeps changing</summary>
        public static readonly TimeSpan MinGap = TimeSpan.FromSeconds(20);
        readonly Func<double> random;
        string sentSignature;
        DateTimeOffset sentAt = DateTimeOffset.MinValue;
        public int Hellos;
        public bool Revoked;
        public string LastError;
        public DateTimeOffset? LastHello;
        public string PlantName;
        public string LatestManifestUrl;
        public string LatestVersion;
        public List<string> SiteModules = new List<string>();

        /// <param name="send">(path, json body, bearer token or null) → the answer; throws WebException-like on no connection</param>
        /// <param name="sign">the device key's signature (base64, P1363) over a message</param>
        public SiteLink(string serverId, Func<string, string, string, SiteAnswer> send, Func<byte[], string> sign, Func<DateTimeOffset> now = null, Func<double> random = null)
        {
            this.serverId = serverId;
            this.send = send;
            this.sign = sign;
            this.now = now ?? (() => DateTimeOffset.UtcNow);
            var rnd = new Random(serverId.GetHashCode() ^ Environment.TickCount);
            this.random = random ?? (() => { lock (rnd) return rnd.NextDouble(); });
        }

        /// <summary>the next routine hello: the poll, ±15%</summary>
        public TimeSpan NextInterval() { return TimeSpan.FromSeconds(PollSeconds * (0.85 + 0.3 * random())); }

        /// <summary>true when a hello goes now: the routine one is due, or the state changed (and the last one is 20 s old)</summary>
        public bool Due(string signature)
        {
            var t = now();
            if (t >= nextHello) return true;
            return signature != null && signature != sentSignature && t - sentAt >= MinGap;
        }

        /// <summary>The token for the modules, or null (no connection yet, or revoked).</summary>
        public string Token { get { return Revoked ? null : token; } }

        public void Event(string kind, Dictionary<string, string> detail)
        {
            var d = "{" + string.Join(",", detail.Select(kv => Json.Quote(kv.Key) + ":" + Json.Quote(kv.Value))) + "}";
            lock (events)
            {
                events.Enqueue("{\"kind\":" + Json.Quote(kind) + ",\"detail\":" + d + "}");
                while (events.Count > 50) events.Dequeue();
            }
        }

        public int PendingEvents { get { lock (events) return events.Count; } }

        /// <summary>A token now if there is none or it is old. False when the site refused (revoked sets Revoked).</summary>
        public bool EnsureToken()
        {
            if (Revoked) return false;
            if (token != null && now() - tokenAt < TimeSpan.FromMinutes(TokenMinutes)) return true;
            var first = send("api/server/token", "{\"serverId\":" + Json.Quote(serverId) + "}", null);
            if (Refused(first)) return false;
            var nonce = Json.Str(first.Body, "nonce");
            if (nonce == null) { LastError = "token: no nonce"; return false; }
            var second = send("api/server/token", "{\"serverId\":" + Json.Quote(serverId) + ",\"nonce\":" + Json.Quote(nonce) + ",\"signature\":" + Json.Quote(sign(DeviceKey.TokenMessage(serverId, nonce))) + "}", null);
            if (Refused(second)) return false;
            token = Json.Str(second.Body, "token");
            tokenAt = now();
            return token != null;
        }

        bool Refused(SiteAnswer a)
        {
            if (a.Status == 200 && a.Body != null && !(a.Body.ContainsKey("ok") && a.Body["ok"] is bool && !(bool)a.Body["ok"])) return false;
            if (a.Body != null && a.Body.ContainsKey("revoked")) Revoked = true;
            LastError = "HTTP " + a.Status + " " + (Json.Str(a.Body, "error") ?? "");
            token = null;
            return true;
        }

        /// <summary>
        /// One turn: a token if needed, the events waiting, then hello when it is due. Returns the commands the site sent (each a verb
        /// and its args), which the caller runs and answers with CommandResult. No throw: a failure is LastError, tried again next turn.
        /// </summary>
        public List<KeyValuePair<string, Dictionary<string, object>>> Tick(Func<string> helloBody, string signature = null)
        {
            var commands = new List<KeyValuePair<string, Dictionary<string, object>>>();
            try
            {
                if (!EnsureToken()) return commands;
                FlushEvents();
                if (!Due(signature)) return commands;
                sentSignature = signature;
                sentAt = now();
                Hellos++;
                var a = send("api/server/hello", helloBody(), token);
                if (a.Status == 401) { token = null; Refused(a); return commands; }
                if (Refused(a)) return commands;
                LastError = null;
                LastHello = now();
                object poll;
                PollSeconds = a.Body.TryGetValue("poll", out poll) && poll is double ? Math.Max(15, Math.Min(3600, (int)(double)poll)) : 900;
                nextHello = now() + NextInterval();
                PlantName = Json.Str(a.Body, "supplierName") ?? Json.Str(a.Body, "plantName");
                SiteModules = Json.Strings(a.Body, "modules");
                SiteProfile = Json.Str(a.Body, "profile");
                var latest = Json.Obj(a.Body, "latest");
                LatestVersion = Json.Str(latest, "version");
                LatestManifestUrl = Json.Str(latest, "manifestUrl");
                object list;
                if (a.Body.TryGetValue("commands", out list) && list is List<object>)
                    foreach (var c in ((List<object>)list).OfType<Dictionary<string, object>>())
                    {
                        var args = Json.Obj(c, "args") ?? new Dictionary<string, object>();
                        args["id"] = Json.Str(c, "id");
                        commands.Add(new KeyValuePair<string, Dictionary<string, object>>(Json.Str(c, "verb"), args));
                    }
            }
            catch (Exception e)
            {
                LastError = e.Message;
            }
            return commands;
        }

        void FlushEvents()
        {
            while (true)
            {
                string e;
                lock (events)
                {
                    if (events.Count == 0) return;
                    e = events.Peek();
                }
                var a = send("api/server/event", e, token);
                if (a.Status != 200) { LastError = "event: HTTP " + a.Status; return; }
                lock (events) events.Dequeue();
            }
        }

        readonly object tokenGate = new object();

        /// <summary>
        /// One POST with the token, from outside the hello turn (discovery runs on its own timers). Returns the HTTP status, 0 when there
        /// is no connection or no token (revoked, or the site refused it). The token is renewed here when it is old.
        /// </summary>
        public int Post(string path, string body)
        {
            try
            {
                string t;
                lock (tokenGate)
                {
                    if (!EnsureToken()) return 0;
                    t = token;
                }
                var a = send(path, body, t);
                if (a.Status == 401) lock (tokenGate) { token = null; }
                return a.Status;
            }
            catch (Exception e)
            {
                LastError = e.Message;
                return 0;
            }
        }

        /// <summary>true when the site took it (or no longer waits for it: 404 = already done or cancelled), so it need not be sent again</summary>
        public bool CommandResult(string id, bool ok, string resultJson)
        {
            try
            {
                if (!EnsureToken()) return false;
                var a = send("api/server/command-result", "{\"id\":" + Json.Quote(id) + ",\"ok\":" + (ok ? "true" : "false") + ",\"result\":" + (resultJson ?? "{}") + "}", token);
                if (a != null && (a.Status == 200 || a.Status == 404)) return true;
                LastError = "command-result " + (a == null ? "no answer" : "HTTP " + a.Status + " " + (Json.Str(a.Body, "error") ?? ""));
                return false;
            }
            catch (Exception e)
            {
                LastError = e.Message;
                return false;
            }
        }

        /// <summary>The real transport: HTTPS to the paired site (127.0.0.1 for the CI stand-in), JSON both ways, no redirects.</summary>
        public static Func<string, string, string, SiteAnswer> Http(string site)
        {
            var err = SiteClient.CheckSite(site);
            if (err != null) throw new ArgumentException("the paired site address is not allowed: " + site);
            var baseUri = new Uri(site.TrimEnd('/') + "/");
            return (path, body, bearer) =>
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                var req = (HttpWebRequest)WebRequest.Create(new Uri(baseUri, path));
                req.Method = "POST";
                req.ContentType = "application/json; charset=utf-8";
                req.UserAgent = "GOLD FLOW Server/" + HostRuntime.Version;
                req.Timeout = 30000;
                req.ReadWriteTimeout = 30000;
                req.AllowAutoRedirect = false;
                if (bearer != null) req.Headers[HttpRequestHeader.Authorization] = "Bearer " + bearer;
                var bytes = ConfigFile.Utf8NoBom.GetBytes(body);
                HttpWebResponse resp;
                try
                {
                    using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                    resp = (HttpWebResponse)req.GetResponse();
                }
                catch (WebException e)
                {
                    resp = e.Response as HttpWebResponse;
                    if (resp == null) throw;
                }
                using (resp)
                using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    var text = r.ReadToEnd();
                    Dictionary<string, object> o = null;
                    try { o = Json.ParseObject(text); } catch (FormatException) { }
                    DateTimeOffset d;
                    var date = resp.Headers["Date"];
                    return new SiteAnswer
                    {
                        Status = (int)resp.StatusCode,
                        Body = o ?? new Dictionary<string, object>(),
                        Date = date != null && DateTimeOffset.TryParse(date, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out d) ? d : (DateTimeOffset?)null,
                    };
                }
            };
        }
    }
}
