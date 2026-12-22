using System;
using System.Collections.Generic;
using System.IO;
using System.Security;
using System.Security.Principal;
using GoldFlow.Server.Erp;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// The QA of the first-run setup and its messages (the owner 14.12.2026: "תבצע QA על האשף כולל כל הודעות השגיאה", and fix the
    /// instructions when something is wrong): running the setup again keeps the connection, the Hashavshevet account is checked on its own
    /// page, and every refusal says what is wrong and what to do, with the link to the page it names. No Windows API: mono and Windows.
    /// </summary>
    public static class WizardQaTests
    {
        static Dictionary<string, object> Server(string site = "https://gold-mes.vercel.app", string kind = "plant")
        {
            return Json.ParseObject("{\"serverId\":\"srv_1\",\"site\":" + Json.Quote(site) + ",\"kind\":" + Json.Quote(kind) +
                ",\"profile\":\"main-server\",\"plantName\":\"אות הזהב\",\"supplierName\":null,\"pairedAt\":\"2026-12-13T21:10:00.0000000+02:00\"}");
        }

        static SecureString Pw(string s)
        {
            var p = new SecureString();
            foreach (var ch in s) p.AppendChar(ch);
            p.MakeReadOnly();
            return p;
        }

        public static void All(Runner r)
        {
            r.Run("wizard QA: running the setup again keeps the saved connection (no new code, no second server row on the site)", () =>
            {
                var kept = SetupRun.SavedPair(Server(), true);
                Assert.NotNull(kept, "kept");
                Assert.True(kept.Kept, "marked as kept");
                Assert.Equal("srv_1", kept.ServerId, "the same server id");
                Assert.Equal("plant", kept.Kind, "kind");
                Assert.Equal("main-server", kept.Profile, "profile");
                Assert.Equal("אות הזהב", kept.PlantName, "plant");
                // server.json written again keeps the first pairing time
                var json = SetupRun.ServerJson(kept, "https://gold-mes.vercel.app", DateTimeOffset.Parse("2026-12-14T12:00:00+02:00"));
                Assert.Contains("2026-12-13T21:10:00", json, "pairedAt kept");
                Assert.Contains("\"serverId\": \"srv_1\"", json, "server id kept");
            });
            r.Run("wizard QA: no kept connection without the device key, or with a broken server.json (then only a new code)", () =>
            {
                Assert.Null(SetupRun.SavedPair(Server(), false), "the device key is gone");
                Assert.Null(SetupRun.SavedPair(null, true), "no server.json");
                Assert.Null(SetupRun.SavedPair(Server(kind: "other"), true), "unknown kind");
                Assert.Null(SetupRun.SavedPair(Server(site: "http://gold-mes.vercel.app"), true), "not https");
                Assert.Null(SetupRun.SavedPair(Json.ParseObject("{\"kind\":\"plant\",\"site\":\"https://x.example\"}"), true), "no server id");
                var fresh = new PairResult { ServerId = "srv_2", Kind = "plant", PlantName = "p" };
                Assert.False(fresh.Kept, "a new pairing is not kept");
                Assert.Contains("2026-12-14T12:00:00", SetupRun.ServerJson(fresh, "https://x.example", DateTimeOffset.Parse("2026-12-14T12:00:00+02:00")), "a new pairing gets its time");
            });
            r.Run("wizard QA: the Hashavshevet account is checked against Windows on its page: not found, wrong password, disabled, locked, expired", () =>
            {
                var c = new ErpChoice { Account = ErpChoice.Existing, User = @".\hashuser", Password = Pw("x"), InterfaceDir = @"C:\hash\rep\goldflow" };
                Func<int, string> with = code => ErpAccount.CheckOnMachine(c, a => true, (a, p) => code);
                Assert.Equal("erp.userNotFound", ErpAccount.CheckOnMachine(c, a => false, (a, p) => 0), "a name Windows does not know");
                Assert.Equal("erp.passwordWrong", with(1326), "wrong password");
                Assert.Equal("erp.accountDisabled", with(1331), "disabled");
                Assert.Equal("erp.accountDisabled", with(1793), "account expired");
                Assert.Equal("erp.accountLocked", with(1909), "locked out");
                Assert.Equal("erp.passwordExpired", with(1330), "password expired");
                Assert.Equal("erp.passwordExpired", with(1907), "must change the password");
                Assert.Equal("erp.userNotFound", with(1317), "no such user at logon");
                Assert.Null(with(0), "right");
                Assert.Null(with(1385), "right password, logon type not granted here");
                Assert.Null(with(1311), "a domain that does not answer: not blocked here, the apply says it");
                string seen = null;
                ErpAccount.CheckOnMachine(new ErpChoice { Account = ErpChoice.Existing, User = "hashuser", Password = Pw("x") }, a => { seen = a; return true; }, (a, p) => 0);
                Assert.Equal(@".\hashuser", seen, "a bare name is this computer's account");
                var none = ErpAccount.CheckOnMachine(new ErpChoice { Account = ErpChoice.Existing, User = @".\hashuser" }, a => true, (a, p) => { throw new Exception("no logon without a password"); });
                Assert.Equal("erp.passwordMissing", none, "no password typed");
                var calls = 0;
                Assert.Null(ErpAccount.CheckOnMachine(new ErpChoice { Account = ErpChoice.New }, a => { calls++; return false; }, (a, p) => { calls++; return 1326; }), "a new account: nothing to check");
                Assert.Equal(0, calls, "nothing asked of Windows for a new account");
            });
            r.Run("wizard QA: every account refusal names the account and says what to do, in Hebrew and English", () =>
            {
                foreach (var lang in new[] { "he", "en" })
                {
                    T.Lang = lang;
                    foreach (var key in new[] { "erp.userNotFound", "erp.passwordWrong", "erp.accountDisabled", "erp.accountLocked", "erp.passwordExpired" })
                    {
                        var text = T.S(key, @".\hashuser");
                        Assert.Contains(@".\hashuser", text, lang + " " + key + " names the account");
                        Assert.False(text.Contains("{0}"), lang + " " + key + " no empty slot");
                    }
                }
                T.Lang = "he";
            });
            r.Run("wizard QA: the site's refusals carry the link to the page that makes a code, never an empty {0}", () =>
            {
                Assert.Equal("https://gold-mes.vercel.app/manage?tab=servers", SetupRun.SiteLink("https://gold-mes.vercel.app/", SetupRun.ServersPath), "the site's servers page");
                Assert.Equal("https://plant.example.com/downloads", SetupRun.SiteLink(" https://plant.example.com ", SetupRun.DownloadsPath), "a customer's own site");
                Assert.Equal(SiteClient.DefaultSite + "/manage?tab=servers", SetupRun.SiteLink("not a site", SetupRun.ServersPath), "a bad address falls back to the product's site");
                Assert.Equal(SiteClient.DefaultSite + "/downloads", SetupRun.SiteLink(null, SetupRun.DownloadsPath), "no site yet");
                foreach (var lang in new[] { "he", "en" })
                {
                    T.Lang = lang;
                    foreach (var key in new[] { "pair.invalid", "pair.tooMany", "pair.format", "site.bad", "site.https", "site.badAnswer", "site.dns", "site.timeout", "site.tls", "site.unreachable", "site.refused", "site.revoked", "site.notConfigured", "site.noKey" })
                    {
                        var text = SetupRun.SiteProblem(new SiteException(key, "detail"), "https://gold-mes.vercel.app");
                        Assert.False(text.Contains("{0}") || text.Contains("{1}"), lang + " " + key + ": no empty slot");
                        Assert.Contains("(detail)", text, lang + " " + key + ": the detail last");
                    }
                    Assert.Contains("https://gold-mes.vercel.app/manage?tab=servers", SetupRun.SiteProblem(new SiteException("pair.invalid", "x"), "https://gold-mes.vercel.app"), lang + ": a used code links to the page that makes a new one");
                    Assert.Contains("https://gold-mes.vercel.app/manage?tab=servers", T.S("fix.repair", SetupRun.SiteLink("https://gold-mes.vercel.app", SetupRun.ServersPath)), lang + ": a revoked computer links there too");
                    Assert.Contains("https://gold-mes.vercel.app/downloads", T.S("fix.reinstall", SetupRun.SiteLink("https://gold-mes.vercel.app", SetupRun.DownloadsPath)), lang + ": reinstall from the downloads page");
                    Assert.False(T.S("fix.reinstall", "x").Contains("Store"), lang + ": not the Microsoft Store (it is never installed from there)");
                }
                T.Lang = "he";
            });
            r.Run("wizard QA: a stopped apply says what stopped it in words and what to do next, with the log folder", () =>
            {
                T.Lang = "he";
                var account = SetupRun.ApplyFailed(new IdentityNotMappedException("No mapping between account names and security IDs was done."), @"C:\ProgramData\GOLD FLOW Server\logs");
                Assert.Contains(T.S("apply.why.account"), account, "the account, in Hebrew");
                Assert.False(account.Contains("No mapping"), "not Windows' English alone");
                Assert.Contains(@"C:\ProgramData\GOLD FLOW Server\logs", account, "where the log is");
                Assert.Contains("הקודם", account, "what to press");
                var denied = SetupRun.ApplyFailed(new UnauthorizedAccessException("Access to the path 'D:\\x' is denied."), "L");
                Assert.Contains("D:\\x", denied, "the path Windows refused");
                var other = SetupRun.ApplyFailed(new InvalidOperationException("boom"), "L");
                Assert.Contains("boom", other, "an unknown failure keeps its words");
                Assert.False(other.Contains("{0}"), "no empty slot");
            });
            r.Run("wizard QA: a red Hashavshevet line points back to its page; other reds do not", () =>
            {
                var red = new List<CheckLine> { new CheckLine { Id = "erp", Level = Level.Red }, new CheckLine { Id = "site", Level = Level.Green } };
                Assert.True(SelfTest.ErpAccountRed(red), "erp red");
                Assert.False(SelfTest.ErpAccountRed(new List<CheckLine> { new CheckLine { Id = "erp", Level = Level.Yellow }, new CheckLine { Id = "site", Level = Level.Red } }), "erp yellow, site red");
            });
            r.Run("wizard QA: removing a classic install (Server 2019) gives its own uninstall line, not Windows' Apps page", () =>
            {
                var dir = Path.Combine(Path.GetTempPath(), "gf-qa-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                try
                {
                    Assert.Null(SetupRun.ClassicUninstall(dir), "an MSIX package has no uninstall.ps1");
                    File.WriteAllText(Path.Combine(dir, "uninstall.ps1"), "#");
                    var script = SetupRun.ClassicUninstall(dir);
                    Assert.Equal(Path.Combine(dir, "uninstall.ps1"), script, "the classic install's script");
                    Assert.Equal("powershell -ExecutionPolicy Bypass -File \"" + script + "\"", SetupRun.ClassicUninstallLine(script), "the line, quoted");
                    foreach (var lang in new[] { "he", "en" })
                    {
                        T.Lang = lang;
                        var text = T.S("status.uninstall.classic", @"C:\ProgramData\GOLD FLOW Server", script);
                        Assert.Contains(script, text, lang + ": names the script");
                        Assert.Contains("PowerShell", text, lang + ": says where to paste it");
                    }
                    T.Lang = "he";
                }
                finally { Directory.Delete(dir, true); }
            });
        }
    }
}
