using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>The WhatsApp cutover from host 1.2.3 (Setup/Cutover.cs) with a fake 1.2.3 and a fake service.</summary>
    public static class CutoverTests
    {
        sealed class FakeOld : IOldHost
        {
            public readonly List<string> Steps = new List<string>();
            public bool Exists = true;
            public bool TaskExists() { return Exists; }
            public void Disable() { Steps.Add("disable"); }
            public void Enable() { Steps.Add("enable"); }
            public void EndTask() { Steps.Add("end"); }
            public void Run() { Steps.Add("run"); }
            public int KillProcesses() { Steps.Add("kill"); return 2; }
        }

        sealed class PlainBox : ISecretBox
        {
            public byte[] Protect(byte[] p) { return p.Reverse().ToArray(); }
            public byte[] Unprotect(byte[] s) { return s.Reverse().ToArray(); }
        }

        const string Key = "gfw_0123456789abcdef0123456789abcdef0123456789abcdef";

        static HostOptions Setup(out string oldRoot, string roles = "whatsapp", string oldConfig = null)
        {
            var data = PortableTests.Temp();
            var o = HostOptions.Parse(new[] { "cutover", "whatsapp", "--data-dir", data }, PortableTests.Temp());
            var c = new SetupChoice { Roles = roles.Split(',').ToList(), DataDir = PortableTests.Temp() };
            ConfigFile.Write(SetupRun.CoreFile(o), SetupRun.CoreJson(c, "plant"));
            ConfigFile.Write(SetupRun.ServerFile(o), SetupRun.ServerJson(new PairResult { ServerId = "s1", Kind = "plant", Profile = "gold-server", PlantName = "x" }, "https://gold-mes.vercel.app", DateTimeOffset.Now));
            oldRoot = PortableTests.Temp();
            Directory.CreateDirectory(Path.Combine(oldRoot, "data", "whatsapp", "auth", "keys"));
            File.WriteAllText(Path.Combine(oldRoot, "data", "whatsapp", "auth", "creds.json"), "{\"me\":1}");
            File.WriteAllText(Path.Combine(oldRoot, "data", "whatsapp", "auth", "keys", "k1.json"), "{}");
            File.WriteAllBytes(Path.Combine(oldRoot, "data", "config.json"), Encoding.UTF8.GetBytes("\uFEFF" + (oldConfig ?? "{\"site\":\"https://gold-mes.vercel.app\",\"modules\":{\"whatsapp\":{\"enabled\":true,\"token\":\"" + Key + "\",\"workerId\":\"gold-server\"}}}")));
            return o;
        }

        static Cutover Make(HostOptions o, string oldRoot, FakeOld old, List<string> said, Func<string> state, List<string> restarts)
        {
            return new Cutover(o, old, new PlainBox(), () => restarts.Add(WaMode(o)), state, said.Add) { OldRoot = oldRoot, Sleep = t => true };
        }

        static string WaMode(HostOptions o)
        {
            var wa = Json.Obj(Json.Obj(Json.ParseObject(ConfigFile.Read(SetupRun.CoreFile(o))), "settings"), "whatsapp");
            return wa == null ? "none" : Json.Str(wa, "mode") + (wa.ContainsKey("connect") && !(bool)wa["connect"] ? "/dry" : "");
        }

        public static void All(Runner r)
        {
            T.Lang = "he";
            r.Run("cutover: 1.2.3 stops first, the session is copied (the old folder untouched), the key sealed, live, connected", () =>
            {
                string oldRoot;
                var o = Setup(out oldRoot);
                var old = new FakeOld();
                var said = new List<string>();
                var restarts = new List<string>();
                var c = Make(o, oldRoot, old, said, () => "connected", restarts);
                Assert.True(c.Run(true, false, TimeSpan.FromSeconds(30)), string.Join(" | ", said));
                Assert.Equal("disable,end,kill", string.Join(",", old.Steps), "1.2.3 stopped before anything else, and not started again");
                Assert.True(File.Exists(Path.Combine(c.NewAuth, "keys", "k1.json")) && File.Exists(Path.Combine(c.NewAuth, "creds.json")), "the session copied, folders too");
                Assert.True(File.Exists(Path.Combine(c.OldAuth, "creds.json")), "copied, never moved: the old link still works");
                Assert.Equal("live", restarts.Single(), "the service restarted with the module live");
                var secret = Cutover.LoadSecret(o, new PlainBox());
                Assert.Contains(Key, secret, "the key, for the module");
                Assert.Contains("https://gold-mes.vercel.app", secret, "and the paired site");
                Assert.True(!File.ReadAllText(c.SecretFile).Contains(Key), "sealed by the box, not the key in clear");
                Assert.True(!File.ReadAllText(SetupRun.CoreFile(o)).Contains("gfw_"), "the key is not in core.json");
                Assert.Contains("מחובר", said.Last(), "said in Hebrew");
            });

            r.Run("cutover: not connected in time → undone by itself: watch, 1.2.3 enabled and started again", () =>
            {
                string oldRoot;
                var o = Setup(out oldRoot);
                var old = new FakeOld();
                var said = new List<string>();
                var restarts = new List<string>();
                var c = Make(o, oldRoot, old, said, () => "waiting-scan", restarts);
                var t0 = DateTime.UtcNow;
                Assert.True(!c.Run(true, false, TimeSpan.FromMilliseconds(300)), "not live");
                Assert.Equal("disable,end,kill,enable,run", string.Join(",", old.Steps), "1.2.3 back");
                Assert.Equal("live,watch", string.Join(",", restarts), "the module back to watch");
                Assert.Contains("waiting-scan", string.Join(" | ", said), "the last state said");
                Assert.True(File.Exists(Path.Combine(c.OldAuth, "creds.json")), "the old link is still there");
            });

            r.Run("cutover: nothing changes when a check fails (no role, no confirmation, no old config, a bad key, no task to bring back)", () =>
            {
                Func<string, string, bool, bool, string> attempt = (roles, cfg, confirm, taskExists) =>
                {
                    string oldRoot;
                    var o = Setup(out oldRoot, roles, cfg);
                    var old = new FakeOld { Exists = taskExists };
                    var said = new List<string>();
                    var restarts = new List<string>();
                    var c = Make(o, oldRoot, old, said, () => "connected", restarts);
                    var ok = c.Run(confirm, false, TimeSpan.FromSeconds(5));
                    Assert.True(!ok && old.Steps.Count == 0 && restarts.Count == 0 && !File.Exists(c.SecretFile), "nothing changed: " + roles + " " + confirm);
                    return said.Single();
                };
                Assert.Equal(T.S("cut.noRole"), attempt("print", null, true, true), "no WhatsApp role");
                Assert.Equal(T.S("cut.confirm"), attempt("whatsapp", null, false, true), "the primary not confirmed");
                Assert.Equal(T.S("cut.noKey"), attempt("whatsapp", "{\"modules\":{\"whatsapp\":{\"token\":\"nhs_x\"}}}", true, true), "not a worker key");
                Assert.Equal(T.S("cut.oldBroken"), attempt("whatsapp", "{broken", true, true), "broken config");
                Assert.Equal(T.S("cut.noTask"), attempt("whatsapp", null, true, false), "no task to bring back");
            });

            r.Run("cutover: the dry run does everything but the connection, and waits for dry-run", () =>
            {
                string oldRoot;
                var o = Setup(out oldRoot);
                var old = new FakeOld();
                var restarts = new List<string>();
                var c = Make(o, oldRoot, old, new List<string>(), () => "dry-run", restarts);
                Assert.True(c.Run(true, true, TimeSpan.FromSeconds(5)), "dry run");
                Assert.Equal("live/dry", restarts.Single(), "live, connect false");
                c.Undo(null);
                Assert.Equal("disable,end,kill,enable,run", string.Join(",", old.Steps), "--undo brings 1.2.3 back");
                Assert.Equal("watch", WaMode(o), "watch");
            });

            r.Run("setup again after the cutover keeps WhatsApp live (a role change must not switch it back to watch while 1.2.3 is off)", () =>
            {
                string oldRoot;
                var o = Setup(out oldRoot, "whatsapp,print");
                Make(o, oldRoot, new FakeOld(), new List<string>(), () => "connected", new List<string>()).Run(true, false, TimeSpan.FromSeconds(5));
                var before = Json.ParseObject(ConfigFile.Read(SetupRun.CoreFile(o)));
                var again = SetupRun.KeepModuleSettings(SetupRun.CoreJson(new SetupChoice { Roles = new List<string> { "whatsapp" }, DataDir = "D:\\x" }, "plant"), before);
                Assert.Equal("live", Json.Str(Json.Obj(Json.Obj(Json.ParseObject(again), "settings"), "whatsapp"), "mode"), "kept");
                var noWa = SetupRun.KeepModuleSettings(SetupRun.CoreJson(new SetupChoice { Roles = new List<string> { "print" }, DataDir = "D:\\x" }, "plant"), before);
                Assert.Null(Json.Obj(Json.Obj(Json.ParseObject(noWa), "settings"), "whatsapp"), "not when WhatsApp is no longer ticked");
            });

            r.Run("the host hands the key to the WhatsApp module only, as one stdin line", () =>
            {
                var line = HostRuntime.SecretLine("whatsapp", "{\"key\":\"" + Key + "\",\"site\":\"https://x\"}");
                var o = Json.ParseObject(line);
                Assert.Equal("secret", Json.Str(o, "t"), "a secret line");
                Assert.Equal("whatsapp", Json.Str(o, "module"), "for whatsapp");
                Assert.Equal(Key, Json.Str(Json.Obj(o, "value"), "key"), "the key");
            });

            if (Environment.OSVersion.Platform == PlatformID.Win32NT)
                r.Run("DPAPI (Windows): the key sealed by the elevated cutover opens again, and only with this program's entropy", () =>
                {
                    var box = new DpapiBox();
                    var sealedBytes = box.Protect(Encoding.UTF8.GetBytes(Key));
                    Assert.True(!Encoding.UTF8.GetString(sealedBytes).Contains("gfw_"), "sealed");
                    Assert.Equal(Key, Encoding.UTF8.GetString(box.Unprotect(sealedBytes)), "opens");
                    var threw = false;
                    try { System.Security.Cryptography.ProtectedData.Unprotect(sealedBytes, null, System.Security.Cryptography.DataProtectionScope.LocalMachine); }
                    catch (System.Security.Cryptography.CryptographicException) { threw = true; }
                    Assert.True(threw, "not without the entropy");
                });

            r.Run("json: Write gives back what Parse read", () =>
            {
                var text = "{\"a\":[1,2.5,true,null,\"ש\\\"\"],\"b\":{},\"c\":{\"d\":false}}";
                var back = Json.Write(Json.ParseObject(text));
                Assert.Equal(Json.Write(Json.ParseObject(back)), back, "stable");
                Assert.Equal("ש\"", (string)((List<object>)Json.ParseObject(back)["a"])[4], "strings");
            });
        }
    }
}
