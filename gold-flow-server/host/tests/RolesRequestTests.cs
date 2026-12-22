using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// A role change from the site's servers page (the owner 15.12, "כן, לבנות מהאתר", Setup/RolesRequest.cs): the service checks and queues it
    /// (GitHub's token sealed), the SYSTEM updater applies it once with the saved choice and Hashavshevet left alone, the result goes back.
    /// </summary>
    public static class RolesRequestTests
    {
        sealed class PlainBox : ISecretBox
        {
            public byte[] Protect(byte[] p) { return p.Reverse().ToArray(); }
            public byte[] Unprotect(byte[] s) { return s.Reverse().ToArray(); }
        }

        const string Token = "AB12CD34EF56GH78IJ90KL12MN34";

        /// <summary>a computer set up before: server.json (plant, the profile) and setup.json (its roles, its data folder)</summary>
        static HostOptions Computer(string profile, string roles, string kind = "plant", bool setup = true)
        {
            var o = HostOptions.Parse(new[] { "console", "--data-dir", PortableTests.Temp() }, PortableTests.Temp());
            Directory.CreateDirectory(o.ConfigDir);
            ConfigFile.Write(SetupRun.ServerFile(o), "{\"serverId\":\"srv-1\",\"kind\":" + Json.Quote(kind) + ",\"profile\":" + Json.Quote(profile) +
                ",\"site\":\"https://gold-mes.vercel.app\",\"plantName\":\"אות הזהב\",\"pairedAt\":\"2026-12-15T09:00:00Z\"}\n");
            if (setup)
                ConfigFile.Write(SetupRun.SetupFile(o), "{\"lang\":\"he\",\"roles\":" + Json.Array(RolesRequest.List(roles)) +
                    ",\"dataDir\":\"D:\\\\GOLD FLOW Data\",\"timeSource\":true,\"backupLive\":true,\"erpAccount\":\".\\\\Administrator\"}\n");
            return o;
        }

        static Dictionary<string, object> Args(string on, string off, string token = null)
        {
            var d = new Dictionary<string, object> { { "id", "cmd-1" }, { "on", on }, { "off", off } };
            if (token != null) d["ciToken"] = token;
            return d;
        }

        static PairResult Pair(string profile, string kind = "plant")
        {
            return new PairResult { ServerId = "srv-1", Kind = kind, Profile = profile, PairedAt = "2026-12-15T09:00:00Z" };
        }

        public static void All(Runner r)
        {
            r.Run("roles from the site: a closed list; erp and supplier printing never; ci only where the profile names it; GitHub's token with ci only", () =>
            {
                var req = new Func<string, string, RolesRequest.Request>((on, off) => new RolesRequest.Request { Id = "c", On = RolesRequest.List(on), Off = RolesRequest.List(off) });
                Assert.Equal(null, RolesRequest.Check(req("ci", "print"), "plant", "gold-server", true), "GOLD SERVER: ci on with a token");
                Assert.Equal(null, RolesRequest.Check(req("whatsapp, attendance", ""), "plant", "main-server", false), "MAIN SERVER: two roles on");
                Assert.True(RolesRequest.Check(req("ci", ""), "plant", "main-server", true) != null, "ci is not offered on MAIN SERVER");
                Assert.True(RolesRequest.Check(req("ci", ""), "plant", "customer-default", true) != null, "nor at a customer");
                Assert.True(RolesRequest.Check(req("ci", ""), "plant", "gold-server", false) != null, "ci without the token");
                Assert.True(RolesRequest.Check(req("erp", ""), "plant", "main-server", false) != null, "Hashavshevet stays in the setup window");
                Assert.True(RolesRequest.Check(req("", "erp"), "plant", "main-server", false) != null, "also off");
                Assert.True(RolesRequest.Check(req("supplier-print", ""), "supplier", "external-supplier", false) != null, "a supplier's computer");
                Assert.True(RolesRequest.Check(req("print", "print"), "plant", "gold-server", false) != null, "on and off at once");
                Assert.True(RolesRequest.Check(req("", ""), "plant", "gold-server", false) != null, "nothing to change");
                Assert.True(RolesRequest.Check(req("calc.exe", ""), "plant", "gold-server", false) != null, "an unknown role");
                Assert.Equal("main,print,erp,ci", string.Join(",", RolesRequest.Roles(new[] { "main", "print", "erp", "kiosk" }, req("ci", "kiosk"))), "less off, plus on; erp kept");
            });

            r.Run("roles from the site: the service queues the change and seals the token; a bad one is answered at once", () =>
            {
                var box = new PlainBox();
                var o = Computer("gold-server", "main,print,whatsapp,kiosk");
                Assert.Equal(null, RolesRequest.Queue(o, box, Args("ci", "", Token), DateTimeOffset.Now), "queued");
                Assert.True(File.Exists(RolesRequest.RequestFile(o)), "the request");
                Assert.False(File.ReadAllText(RolesRequest.RequestFile(o)).Contains(Token), "the token is not in the request");
                Assert.False(File.ReadAllText(RolesRequest.TokenFile(o)).Contains(Token), "nor written as it is");
                Assert.True(RolesRequest.Queue(o, box, Args("print", ""), DateTimeOffset.Now) != null, "one change at a time");

                var main = Computer("main-server", "main,print,kiosk");
                Assert.True(RolesRequest.Queue(main, box, Args("ci", "", Token), DateTimeOffset.Now) != null, "ci on MAIN SERVER");
                Assert.True(RolesRequest.Queue(main, box, Args("whatsapp", "", Token), DateTimeOffset.Now) != null, "a token without ci");
                Assert.True(RolesRequest.Queue(main, box, Args("ci", "", "abc; rm -rf"), DateTimeOffset.Now) != null, "a token that isn't one");
                Assert.False(File.Exists(RolesRequest.RequestFile(main)), "nothing queued");
                var fresh = Computer("gold-server", "", setup: false);
                Assert.True(RolesRequest.Queue(fresh, box, Args("print", ""), DateTimeOffset.Now) != null, "a computer whose setup never finished");
            });

            r.Run("roles from the site: the updater applies it once, with the saved choice, Hashavshevet untouched, and the token handed over", () =>
            {
                var box = new PlainBox();
                var o = Computer("gold-server", "main,print,whatsapp,kiosk");
                Assert.False(RolesRequest.RunPending(o, box, Pair("gold-server"), (c, p, l) => { throw new Exception("nothing to run"); }), "no request: nothing runs");
                RolesRequest.Queue(o, box, Args("ci", "kiosk", Token), DateTimeOffset.Now);
                SetupChoice got = null;
                var ran = RolesRequest.RunPending(o, box, Pair("gold-server"), (c, p, line) => { got = c; line("ci.installed"); });
                Assert.True(ran, "ran");
                Assert.Equal("main,print,whatsapp,ci", string.Join(",", got.Roles), "the roles after the change");
                Assert.Equal(Token, got.CiToken, "the token reaches the CI step");
                Assert.Equal(@"D:\GOLD FLOW Data", got.DataDir, "the saved data folder");
                Assert.True(got.TimeSource && got.BackupLive, "the saved ticks");
                Assert.Equal(".\\Administrator", got.Erp.User, "the Hashavshevet account kept as it was");
                Assert.False(File.Exists(RolesRequest.RequestFile(o)), "the request is gone");
                Assert.False(File.Exists(RolesRequest.TokenFile(o)), "and the sealed token");
                Assert.False(RolesRequest.RunPending(o, box, Pair("gold-server"), (c, p, l) => { throw new Exception("twice"); }), "once only");
                var res = RolesRequest.PeekResult(o);
                Assert.Equal("cmd-1", res.Item1, "the command's id");
                Assert.True(res.Item2, "ok");
                Assert.True(res.Item3.Contains("\"ci\"") && res.Item3.Contains("ci.installed"), "roles and lines: " + res.Item3);
                Assert.False(res.Item3.Contains(Token), "never the token");
                Assert.NotNull(RolesRequest.PeekResult(o), "kept until the site has it");
                RolesRequest.DropResult(o);
                Assert.Equal(null, RolesRequest.PeekResult(o), "then gone");
            });

            r.Run("a full backup from the site (the owner 16.12): the setup's ticks (time source, offline copy, files, backup) are set with the roles; a closed list; backup live with or without a token sealed (0.28.4: the copy comes through the site)", () =>
            {
                var req = new Func<string, string, RolesRequest.Request>((on, off) => new RolesRequest.Request { Id = "c", TickOn = RolesRequest.List(on), TickOff = RolesRequest.List(off) });
                Assert.Equal(null, RolesRequest.Check(req("time,offline-copy", ""), "plant", "main-server", false), "ticks alone are a change");
                Assert.True(RolesRequest.Check(req("firewall-off", ""), "plant", "main-server", false) != null, "an unknown tick");
                Assert.True(RolesRequest.Check(req("time", "time"), "plant", "main-server", false) != null, "on and off at once");
                var box = new PlainBox();
                var o = Computer("main-server", "main,print,kiosk");
                var args = Args("attendance,whatsapp", "");
                args["tickOn"] = "time,offline-copy,files";
                args["tickOff"] = "backup";
                Assert.Equal(null, RolesRequest.Queue(o, box, args, DateTimeOffset.Now), "queued");
                SetupChoice got = null;
                RolesRequest.RunPending(o, box, Pair("main-server"), (c, p, l) => { got = c; });
                Assert.Equal("main,print,kiosk,attendance,whatsapp", string.Join(",", got.Roles), "the roles");
                Assert.True(got.TimeSource && got.OfflineCopy && got.FilesLive, "the ticks on");
                Assert.False(got.BackupLive, "and off");
                Assert.True(RolesRequest.PeekResult(o).Item2, "ok");
                RolesRequest.DropResult(o);

                var noToken = Computer("main-server", "main,print,kiosk");
                var a2 = Args("", "");
                a2["tickOn"] = "backup";
                Assert.Equal(null, RolesRequest.Queue(noToken, box, a2, DateTimeOffset.Now), "queued");
                ConfigFile.Write(SetupRun.SetupFile(noToken), "{\"lang\":\"he\",\"roles\":[\"main\",\"print\",\"kiosk\"],\"dataDir\":\"D:\\\\GOLD FLOW Data\",\"backupLive\":false}\n");
                SetupChoice applied = null;
                RolesRequest.RunPending(noToken, box, Pair("main-server"), (c, p, l) => { applied = c; });
                Assert.True(applied.BackupLive, "backup live is turned on with no token on this computer: the site hands the links");
                var res = RolesRequest.PeekResult(noToken);
                Assert.True(res.Item2, "the change goes");
                Assert.False(res.Item3.Contains("GitHub read token"), "and nothing asks for a token: " + res.Item3);
            });

            r.Run("a module a newer version adds to a role reaches a computer set up before (16.12: MAIN had attendance but no lumen); additions only", () =>
            {
                var before = "{\n  \"roles\": [\"main\", \"attendance\", \"kiosk\"],\n  \"modules\": [\"backup\", \"monitor\", \"cache\", \"files\", \"adkanit\", \"kiosk\", \"offline\", \"time\"],\n  \"kind\": \"plant\",\n  \"dataDir\": \"D:\\\\GOLD FLOW Data\",\n  \"dataCapGb\": 200,\n  \"settings\": { \"files\": { \"mode\": \"live\" } }\n}\n";
                List<string> added;
                var next = RolePlan.WithRoleModules(before, out added);
                Assert.Equal("lumen", string.Join(",", added), "the missing module of a role it has");
                var cfg = Json.ParseObject(next);
                Assert.Equal("backup,monitor,cache,files,adkanit,kiosk,offline,time,lumen", string.Join(",", Json.Strings(cfg, "modules")), "added at the end; the ticks' modules kept");
                Assert.Equal("live", Json.Str(Json.Obj(Json.Obj(cfg, "settings"), "files"), "mode"), "the settings kept");
                Assert.Equal(@"D:\GOLD FLOW Data", Json.Str(cfg, "dataDir"), "the data folder kept");
                Assert.Equal(null, RolePlan.WithRoleModules(next, out added), "nothing missing: the file is left as it is");
                var extra = "{\"roles\": [\"print\"], \"modules\": [\"print\", \"printers\", \"cache\", \"lumen\"], \"kind\": \"plant\"}";
                Assert.Equal(null, RolePlan.WithRoleModules(extra, out added), "a module no role brings is never removed here");
                var supplier = "{\"roles\": [\"supplier-print\"], \"modules\": [\"supplier-print\"], \"kind\": \"supplier\"}";
                RolePlan.WithRoleModules(supplier, out added);
                Assert.True(added.All(m => Catalog.SupplierModules.Contains(m)), "a supplier gets only its own modules: " + string.Join(",", added));
            });

            r.Run("roles from the site: an updater run ended before its result (16.12) is reported after 100 minutes, not left waiting", () =>
            {
                var box = new PlainBox();
                var o = Computer("gold-server", "main,print,whatsapp");
                RolesRequest.Queue(o, box, Args("ci", "", Token), DateTimeOffset.Now);
                // the run is ended inside the apply step (Windows ends the process: no catch runs): the marker stays, no result is written
                SetupChoice seen = null;
                RolesRequest.RunPending(o, box, Pair("gold-server"), (c, p, l) =>
                {
                    seen = c;
                    Assert.True(File.Exists(RolesRequest.RunningFile(o)), "the marker is there while it runs");
                });
                Assert.NotNull(seen, "it ran");
                Assert.False(File.Exists(RolesRequest.RunningFile(o)), "a run that ends normally leaves no marker");
                RolesRequest.DropResult(o);
                File.WriteAllText(RolesRequest.RunningFile(o), "{\"id\":\"cmd-1\",\"at\":\"" + DateTimeOffset.UtcNow.ToString("o") + "\"}");
                Assert.True(File.Exists(RolesRequest.RunningFile(o)), "the marker of the run");
                Assert.Equal(null, RolesRequest.PeekResult(o, DateTimeOffset.UtcNow.AddMinutes(30)), "still within the updater's time");
                var late = RolesRequest.PeekResult(o, DateTimeOffset.UtcNow.AddMinutes(101));
                Assert.NotNull(late, "reported");
                Assert.Equal("cmd-1", late.Item1, "the command's id");
                Assert.False(late.Item2, "as failed");
                Assert.True(late.Item3.Contains("ended before it finished"), late.Item3);
                RolesRequest.DropResult(o);
                Assert.False(File.Exists(RolesRequest.RunningFile(o)), "sent once");
                Assert.Equal(null, RolesRequest.PeekResult(o, DateTimeOffset.UtcNow.AddMinutes(200)), "nothing more");
            });

            r.Run("roles from the site: a result the service can't read is reported as failed under the marker's id, with the reason", () =>
            {
                var box = new PlainBox();
                var o = Computer("gold-server", "main");
                File.WriteAllText(RolesRequest.RunningFile(o), "{\"id\":\"cmd-9\",\"at\":\"" + DateTimeOffset.UtcNow.ToString("o") + "\"}");
                File.WriteAllText(RolesRequest.ResultFile(o), "{\"id\":\"cmd-9\",\"ok\":tru");
                string why;
                var res = RolesRequest.PeekResult(o, DateTimeOffset.UtcNow, out why);
                Assert.NotNull(why, "the reason");
                Assert.True(why.StartsWith("the result could not be read"), why);
                Assert.Equal("cmd-9", res.Item1, "the marker's id");
                Assert.False(res.Item2, "failed");
                Assert.False(File.Exists(RolesRequest.ResultFile(o)), "the bad file is gone");
                RolesRequest.DropResult(o);
                Assert.False(File.Exists(RolesRequest.RunningFile(o)), "and the marker once sent");
            });

            r.Run("ci: install.ps1's log lines leave the computer redacted (a token-like string becomes ***), the last lines only", () =>
            {
                Assert.Equal("token *** done", CiRunner.Redact("token " + Token + "XYZ done"), "a token");
                Assert.Equal("Restart Windows, then run the setup again", CiRunner.Redact("  Restart Windows, then run the setup again "), "plain text kept");
                var root = PortableTests.Temp();
                Assert.Equal(0, CiRunner.SetupTail(root).Count, "no log");
                Directory.CreateDirectory(Path.Combine(root, "logs"));
                File.WriteAllText(CiRunner.SetupLogFile(root), string.Join("\r\n", Enumerable.Range(1, 30).Select(i => "line " + i)) + "\r\n");
                var tail = CiRunner.SetupTail(root);
                Assert.Equal(12, tail.Count, "12 lines");
                Assert.Equal("line 30", tail.Last(), "the last");
            });

            r.Run("roles from the site: a request the updater refuses or that fails says why, and is not tried again", () =>
            {
                var box = new PlainBox();
                var o = Computer("gold-server", "print");
                RolesRequest.Queue(o, box, Args("whatsapp", ""), DateTimeOffset.Now);
                // the profile changed in between (or the file was edited): the updater checks again
                Assert.True(RolesRequest.RunPending(o, box, Pair("main-server"), (c, p, l) => { }), "ran");
                var r1 = RolesRequest.PeekResult(o);
                Assert.True(r1.Item2, "whatsapp is offered on main-server too");
                RolesRequest.DropResult(o);

                File.WriteAllText(RolesRequest.RequestFile(o), "{\"id\":\"cmd-2\",\"on\":[\"erp\"],\"off\":[]}");
                Assert.True(RolesRequest.RunPending(o, box, Pair("main-server"), (c, p, l) => { throw new Exception("must not run"); }), "ran");
                var r2 = RolesRequest.PeekResult(o);
                Assert.False(r2.Item2, "refused");
                Assert.True(r2.Item3.Contains("erp"), r2.Item3);
                RolesRequest.DropResult(o);

                RolesRequest.Queue(o, box, Args("main", ""), DateTimeOffset.Now);
                Assert.True(RolesRequest.RunPending(o, box, Pair("gold-server"), (c, p, l) => { throw new InvalidOperationException("service did not start"); }), "ran");
                var r3 = RolesRequest.PeekResult(o);
                Assert.False(r3.Item2, "failed");
                Assert.True(r3.Item3.Contains("service did not start"), r3.Item3);
                Assert.False(File.Exists(RolesRequest.RequestFile(o)), "not tried again");
            });
        }
    }
}
