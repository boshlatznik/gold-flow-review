using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;

namespace GoldFlow.Server.Setup
{
    /// <summary>The site's answer to the pairing code (POST /api/server/pair).</summary>
    public sealed class PairResult
    {
        public string ServerId;
        public string PlantName;
        public string SupplierName;
        /// <summary>"plant" or "supplier"</summary>
        public string Kind;
        public string Profile;
        public List<string> SuggestedModules = new List<string>();
        /// <summary>
        /// the connection kept from an earlier setup (server.json + the device key still on this computer): "שינוי תפקידים" goes on
        /// with it, no new code, so the site keeps one row for this computer (the owner 14.12, QA of the wizard). null for a new pairing.
        /// </summary>
        public string PairedAt;
        public bool Kept { get { return PairedAt != null; } }
    }

    /// <summary>A refusal or a failure, with the text key the screens show.</summary>
    public sealed class SiteException : Exception
    {
        public readonly string Key;
        public readonly int Status;
        public SiteException(string key, string detail, int status = 0) : base(detail) { Key = key; Status = status; }
    }

    /// <summary>
    /// The site's stage-3 endpoints (src/lib/mes/gold-server.server.ts), the two the setup and the self-test need:
    ///   POST /api/server/pair  { code, publicKey, computer, os, version }  → { serverId, plantName, supplierName?, kind, profile, suggestedModules }
    ///   POST /api/server/token { serverId } → { nonce };  { serverId, nonce, signature } → { token, expiresIn }
    /// HTTPS only. Plain http is accepted for 127.0.0.1 / localhost alone: the CI install test runs a local stand-in, so no test ever
    /// reaches the real site.
    /// </summary>
    public sealed class SiteClient
    {
        public const string DefaultSite = "https://gold-mes.vercel.app";

        public readonly Uri Site;
        public int TimeoutMs = 20000;
        /// <summary>The site's Date header on the last answer (the self-test compares it with this computer's clock).</summary>
        public DateTimeOffset? LastDate;

        public SiteClient(string site)
        {
            var err = CheckSite(site);
            if (err != null) throw new SiteException(err, site ?? "");
            Site = new Uri(site.TrimEnd('/') + "/");
        }

        /// <summary>A text key when the address cannot be the site, or null.</summary>
        public static string CheckSite(string site)
        {
            Uri u;
            if (string.IsNullOrWhiteSpace(site) || !Uri.TryCreate(site, UriKind.Absolute, out u)) return "site.bad";
            if (!string.IsNullOrEmpty(u.UserInfo) || !string.IsNullOrEmpty(u.Query) || !string.IsNullOrEmpty(u.Fragment)) return "site.bad";
            if (u.Scheme == Uri.UriSchemeHttps) return null;
            if (u.Scheme == Uri.UriSchemeHttp && (u.Host == "127.0.0.1" || u.Host == "localhost")) return null;
            return "site.https";
        }

        public PairResult Pair(string code, string publicKey, string computer, string os, string version)
        {
            var body = "{\"code\":" + Json.Quote(code) + ",\"publicKey\":" + Json.Quote(publicKey) + ",\"computer\":" + Json.Quote(computer) +
                ",\"os\":" + Json.Quote(os) + ",\"version\":" + Json.Quote(version) + "}";
            var o = Post("api/server/pair", body);
            var r = new PairResult
            {
                ServerId = Json.Str(o, "serverId"),
                PlantName = Json.Str(o, "plantName") ?? "",
                SupplierName = Json.Str(o, "supplierName"),
                Kind = Json.Str(o, "kind"),
                Profile = Json.Str(o, "profile"),
                SuggestedModules = Json.Strings(o, "suggestedModules"),
            };
            if (string.IsNullOrEmpty(r.ServerId) || (r.Kind != "plant" && r.Kind != "supplier")) throw new SiteException("site.badAnswer", "pair: no serverId or kind");
            return r;
        }

        /// <summary>The two-step token: a nonce, signed with the device key. Returns the token's lifetime in seconds (the token is not kept).</summary>
        public int Token(string serverId, Func<byte[], string> sign)
        {
            var first = Post("api/server/token", "{\"serverId\":" + Json.Quote(serverId) + "}");
            var nonce = Json.Str(first, "nonce");
            if (string.IsNullOrEmpty(nonce)) throw new SiteException("site.badAnswer", "token: no nonce");
            var signature = sign(DeviceKey.TokenMessage(serverId, nonce));
            var second = Post("api/server/token", "{\"serverId\":" + Json.Quote(serverId) + ",\"nonce\":" + Json.Quote(nonce) + ",\"signature\":" + Json.Quote(signature) + "}");
            if (string.IsNullOrEmpty(Json.Str(second, "token"))) throw new SiteException("site.badAnswer", "token: no token");
            object exp;
            return second.TryGetValue("expiresIn", out exp) && exp is double ? (int)(double)exp : 0;
        }

        /// <summary>
        /// The site's own clock (POST /api/server/time → { now: ms }), n times: this computer's clock before and after each, so the
        /// self-test can tell the offset to well under a second (the Date header has whole seconds only)
        /// </summary>
        public List<ClockCheck.Sample> TimeSamples(int n)
        {
            var list = new List<ClockCheck.Sample>();
            for (var i = 0; i < n; i++)
            {
                var before = DateTimeOffset.UtcNow;
                var o = Post("api/server/time", "{}");
                var after = DateTimeOffset.UtcNow;
                object now;
                if (!o.TryGetValue("now", out now) || !(now is double)) throw new SiteException("site.badAnswer", "time: no now");
                list.Add(new ClockCheck.Sample { Before = before, After = after, SiteMs = (long)(double)now });
            }
            return list;
        }

        Dictionary<string, object> Post(string path, string json)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var req = (HttpWebRequest)WebRequest.Create(new Uri(Site, path));
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.Accept = "application/json";
            req.UserAgent = "GOLD FLOW Server/" + HostRuntime.Version;
            req.Timeout = TimeoutMs;
            req.ReadWriteTimeout = TimeoutMs;
            req.AllowAutoRedirect = false;
            var bytes = ConfigFile.Utf8NoBom.GetBytes(json);
            HttpWebResponse resp;
            try
            {
                using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                resp = (HttpWebResponse)req.GetResponse();
            }
            catch (WebException e)
            {
                resp = e.Response as HttpWebResponse;
                if (resp == null) throw new SiteException(e.Status == WebExceptionStatus.Timeout ? "site.timeout" : e.Status == WebExceptionStatus.NameResolutionFailure ? "site.dns" : e.Status == WebExceptionStatus.TrustFailure || e.Status == WebExceptionStatus.SecureChannelFailure ? "site.tls" : "site.unreachable", e.Message);
            }
            using (resp)
            {
                var date = resp.Headers["Date"];
                DateTimeOffset d;
                if (date != null && DateTimeOffset.TryParse(date, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out d)) LastDate = d;
                string text;
                using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) text = r.ReadToEnd();
                var status = (int)resp.StatusCode;
                Dictionary<string, object> o;
                try { o = Json.ParseObject(text); }
                catch (FormatException) { throw new SiteException("site.badAnswer", "HTTP " + status + ", not JSON", status); }
                if (status == 200 && !(o.ContainsKey("ok") && o["ok"] is bool && !(bool)o["ok"])) return o;
                var error = Json.Str(o, "error") ?? ("HTTP " + status);
                if (status == 429) throw new SiteException("pair.tooMany", error, status);
                if (status == 400 && path.EndsWith("pair", StringComparison.Ordinal)) throw new SiteException("pair.invalid", error, status);
                if (status == 401 && o.ContainsKey("revoked")) throw new SiteException("site.revoked", error, status);
                if (status == 503) throw new SiteException("site.notConfigured", error, status);
                throw new SiteException("site.refused", error, status);
            }
        }
    }
}
