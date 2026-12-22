using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using GoldFlow.Server.Site;

namespace GoldFlow.Server.Tests
{
    /// <summary>The site link (Site/SiteLink.cs) against a fake site: token, hello, latest, commands, events, revoke.</summary>
    public static class SiteTests
    {
        sealed class FakeSite
        {
            public readonly List<string> Calls = new List<string>();
            public readonly List<string> Bodies = new List<string>();
            public bool Revoked;
            public int HelloStatus = 200;
            public string Latest = "null";
            public string Commands = "[]";
            public string SignedFor;

            public SiteAnswer Send(string path, string body, string bearer)
            {
                Calls.Add(path + (bearer != null ? " +token" : ""));
                Bodies.Add(body);
                var o = Json.ParseObject(body);
                if (path == "api/server/token")
                {
                    if (Revoked) return A(401, "{\"ok\":false,\"error\":\"revoked\",\"revoked\":true}");
                    if (!o.ContainsKey("nonce")) return A(200, "{\"ok\":true,\"nonce\":\"N1\"}");
                    SignedFor = Json.Str(o, "signature");
                    return A(200, "{\"ok\":true,\"token\":\"T1\",\"expiresIn\":3600}");
                }
                if (path == "api/server/hello")
                {
                    if (HelloStatus != 200) return A(HelloStatus, "{\"ok\":false,\"error\":\"refused\"}");
                    return A(200, "{\"ok\":true,\"plantName\":\"אות הזהב\",\"modules\":[\"whatsapp\"],\"latest\":" + Latest + ",\"commands\":" + Commands + ",\"poll\":900}");
                }
                return A(200, "{\"ok\":true}");
            }

            static SiteAnswer A(int status, string json) { return new SiteAnswer { Status = status, Body = Json.ParseObject(json) }; }
        }

        public static void All(Runner r)
        {
            var now = new DateTimeOffset(2026, 12, 2, 10, 0, 0, TimeSpan.Zero);
            Func<DateTimeOffset> clock = () => now;

            r.Run("site link: the token is the site's nonce signed with the device key, over the site's message", () =>
            {
                var site = new FakeSite();
                byte[] signed = null;
                var link = new SiteLink("S1", site.Send, m => { signed = m; return "SIG"; }, clock);
                Assert.True(link.EnsureToken(), "token");
                Assert.Equal("T1", link.Token, "kept in memory");
                Assert.Equal("gold-flow-server/token\nS1\nN1", Encoding.UTF8.GetString(signed), "the site's message");
                Assert.Equal("SIG", site.SignedFor, "the signature sent");
                Assert.True(link.EnsureToken(), "again");
                Assert.Equal(2, site.Calls.Count, "no new token within the hour");
                now = now.AddMinutes(SiteLink.TokenMinutes + 1);
                link.EnsureToken();
                Assert.Equal(4, site.Calls.Count, "renewed before it expires");
            });

            r.Run("site link: Post sends with the token (renewed when old), answers the status, and 0 when there is no token or no connection", () =>
            {
                var site = new FakeSite();
                var link = new SiteLink("S1", site.Send, m => "SIG", clock);
                Assert.Equal(200, link.Post("api/server/discovery", "{\"kind\":\"printers\"}"), "posted");
                Assert.True(site.Calls.Contains("api/server/discovery +token"), "with the bearer token, never without");
                site.Revoked = true;
                now = now.AddMinutes(SiteLink.TokenMinutes + 1);
                Assert.Equal(0, link.Post("api/server/discovery", "{}"), "revoked: no token, nothing sent");
                Assert.True(link.Revoked, "and it is known");
                var down = new SiteLink("S2", (path, body, bearer) => { throw new System.Net.WebException("no connection"); }, m => "SIG", clock);
                Assert.Equal(0, down.Post("api/server/discovery", "{}"), "no connection");
            });

            r.Run("site link: the routine hello every 15 minutes ±15%; a real change goes at once, at most every 20 s; no change, no hello", () =>
            {
                var site = new FakeSite();
                var link = new SiteLink("S1", site.Send, m => "SIG", clock, () => 1.0);
                link.Tick(() => "{}", "a");
                Assert.Equal(1, link.Hellos, "the first at once");
                Assert.Equal(900, link.PollSeconds, "the site's poll");
                Assert.Equal(1035, (int)link.NextInterval().TotalSeconds, "+15% at most");
                Assert.Equal(765, (int)new SiteLink("S2", site.Send, m => "SIG", clock, () => 0.0) { PollSeconds = 900 }.NextInterval().TotalSeconds, "-15% at least");
                now = now.AddMinutes(5);
                link.Tick(() => "{}", "a");
                Assert.Equal(1, link.Hellos, "nothing changed in 5 minutes: no hello");
                link.Tick(() => "{}", "b");
                Assert.Equal(2, link.Hellos, "a module changed: at once");
                now = now.AddSeconds(5);
                link.Tick(() => "{}", "c");
                Assert.Equal(2, link.Hellos, "not twice within 20 s");
                now = now.AddSeconds(16);
                link.Tick(() => "{}", "c");
                Assert.Equal(3, link.Hellos, "after 20 s the change goes");
                now = now.AddMinutes(16);
                link.Tick(() => "{}", "c");
                Assert.Equal(3, link.Hellos, "16 minutes, the routine one is not due yet with +15%");
                now = now.AddMinutes(2);
                link.Tick(() => "{}", "c");
                Assert.Equal(4, link.Hellos, "the routine one");
                var tokenCalls = site.Calls.Count(c => c == "api/server/token");
                Assert.Equal(2, tokenCalls, "one token (two calls: the nonce, then the signature) for the whole 34 minutes");
            });

            r.Run("site link: hello sends what runs and reads latest, the commands and the poll; the next hello waits for the poll", () =>
            {
                var site = new FakeSite { Latest = "{\"version\":\"0.4.0\",\"manifestUrl\":\"https://x.public.blob.vercel-storage.com/server-releases/0.4.0/manifest.json\"}", Commands = "[{\"id\":\"c1\",\"verb\":\"selftest\",\"args\":{}}]" };
                var link = new SiteLink("S1", site.Send, m => "SIG", clock);
                var cmds = link.Tick(() => "{\"version\":\"0.3.0\",\"roles\":[\"whatsapp\"]}");
                Assert.Equal("0.4.0", link.LatestVersion, "latest");
                Assert.Contains("/0.4.0/manifest.json", link.LatestManifestUrl, "its manifest");
                Assert.Equal("selftest", cmds.Single().Key, "the command");
                Assert.Equal("c1", Json.Str(cmds.Single().Value, "id"), "its id");
                Assert.Equal("אות הזהב", link.PlantName, "plant");
                Assert.True(site.Calls.Contains("api/server/hello +token"), "hello with the token");
                Assert.Contains("\"roles\":[\"whatsapp\"]", site.Bodies[site.Calls.IndexOf("api/server/hello +token")], "what runs");
                var count = site.Calls.Count;
                link.Tick(() => "{}");
                Assert.Equal(count, site.Calls.Count, "not before the poll");
                now = now.AddMinutes(18);
                link.Tick(() => "{}");
                Assert.True(site.Calls.Count > count, "after the poll (15 minutes, jitter included)");
            });

            r.Run("site link: a refused hello drops the token and takes a new one next turn; no connection is an error, never a throw", () =>
            {
                var site = new FakeSite { HelloStatus = 401 };
                var link = new SiteLink("S1", site.Send, m => "SIG", clock);
                link.Tick(() => "{}");
                Assert.Null(link.Token, "dropped");
                site.HelloStatus = 200;
                link.Tick(() => "{}");
                Assert.Equal("T1", link.Token, "a new one");
                var down = new SiteLink("S1", (p, b, t) => { throw new System.Net.WebException("no route"); }, m => "SIG", clock);
                down.Tick(() => "{}");
                Assert.Contains("no route", down.LastError, "said");
            });

            r.Run("site link: revoked (\"נתק שרת\") stops asking; events wait in order and go out before hello", () =>
            {
                var site = new FakeSite();
                var link = new SiteLink("S1", site.Send, m => "SIG", clock);
                link.Event("update_applied", new Dictionary<string, string> { { "version", "0.4.0" } });
                link.Event("rollback", new Dictionary<string, string> { { "version", "0.4.1" }, { "reason", "x" } });
                link.Tick(() => "{}");
                var events = site.Calls.Select((c, i) => new { c, i }).Where(x => x.c == "api/server/event +token").Select(x => site.Bodies[x.i]).ToList();
                Assert.Equal(2, events.Count, "both sent");
                Assert.Contains("update_applied", events[0], "in order");
                Assert.True(site.Calls.IndexOf("api/server/event +token") < site.Calls.IndexOf("api/server/hello +token"), "before hello");
                Assert.Equal(0, link.PendingEvents, "none left");
                site.Revoked = true;
                now = now.AddHours(2);
                link.Tick(() => "{}");
                Assert.True(link.Revoked, "revoked");
                Assert.Null(link.Token, "no token for the modules");
                var count = site.Calls.Count;
                link.Tick(() => "{}");
                Assert.Equal(count, site.Calls.Count, "no more calls once revoked");
            });

            r.Run("site link: a command's answer is command-result with its id and the result", () =>
            {
                var site = new FakeSite();
                var link = new SiteLink("S1", site.Send, m => "SIG", clock);
                link.CommandResult("c9", false, "{\"error\":\"cutover is not in this version\"}");
                var i = site.Calls.IndexOf("api/server/command-result +token");
                Assert.True(i >= 0, "sent");
                Assert.Contains("\"id\":\"c9\",\"ok\":false", site.Bodies[i], "id and ok");
            });

            r.Run("the host runs only the site's closed command list; the rest is answered, never run", () =>
            {
                var src = System.IO.File.ReadAllText(System.IO.Path.Combine(Environment.GetEnvironmentVariable("GF_HOST_SRC") ?? System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "..", "src"), "HostRuntime.cs"));
                var cases = System.Text.RegularExpressions.Regex.Matches(src.Substring(src.IndexOf("void RunCommand", StringComparison.Ordinal)), "case \"([a-z-]+)\":").Cast<System.Text.RegularExpressions.Match>().Select(m => m.Groups[1].Value).Distinct().ToList();
                Assert.Equal("pin,rollback,selftest,send-logs,rediscover", string.Join(",", cases.Take(5)), "only these run");
                Assert.Contains("is not in this version", src, "the rest is answered");
            });
        }
    }
}
