using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Update;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// The host's own update (0.24.0, Update/HostUpdater.cs): the classic package named in the signed manifest, fetched from the release
    /// store, checked by sha256 and size, unpacked into the admin-only folder, installed; then kept, or the copy before installed again.
    /// The release "with-host" (test/fixtures/release/make.mjs) is signed by the throwaway test key and names a classic zip.
    /// </summary>
    public static class HostUpdaterTests
    {
        const string Store = "https://abc.public.blob.vercel-storage.com/server-releases/0.9.6/manifest.json";

        static string Fixtures
        {
            get
            {
                var env = Environment.GetEnvironmentVariable("GF_RELEASE_FIXTURES");
                return env ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "..", "..", "test", "fixtures", "release");
            }
        }

        static IList<byte[]> TestKey() { return new List<byte[]> { Release.ParsePublicKey(File.ReadAllText(Path.Combine(Fixtures, "test-key.pub"))) }; }

        sealed class Rig
        {
            public HostUpdateEnv Env;
            public List<string> Installed = new List<string>();
            public List<Uri> Fetched = new List<Uri>();
            public string Service = "running";
            public DateTimeOffset Clock = new DateTimeOffset(2026, 12, 15, 10, 0, 0, TimeSpan.Zero);
            public byte[] Zip = File.ReadAllBytes(Path.Combine(Fixtures, "with-host", "GoldFlowServer-classic.zip"));
            public HostUpdater U { get { return new HostUpdater(Env); } }
        }

        /// <summary>a data folder whose core runs release 0.9.6 ("good" or "trial"), a program folder on host 0.9.5 with its install.ps1</summary>
        static Rig Make(string coreState = "good", bool source = true, string host = "0.9.5")
        {
            var root = PortableTests.Temp();
            var data = Path.Combine(root, "data");
            var prog = Path.Combine(root, "Program Files", "GOLD FLOW Server");
            Directory.CreateDirectory(prog);
            File.WriteAllText(Path.Combine(prog, "GoldFlowServer.exe"), "old exe");
            File.WriteAllText(Path.Combine(prog, "install.ps1"), "# old install");
            var store = new UpdateStore(data, TestKey(), "0.9.0");
            var dir = Path.Combine(Fixtures, "with-host");
            store.Stage(p => File.ReadAllBytes(Path.Combine(dir, p.Replace('/', Path.DirectorySeparatorChar))));
            store.Activate("0.9.6", DateTimeOffset.Now);
            if (coreState == "good") store.MarkGood(DateTimeOffset.Now);
            if (source) HostUpdater.SaveSource(data, "0.9.6", Store);
            var rig = new Rig();
            rig.Env = new HostUpdateEnv
            {
                DataDir = data,
                ProgramDir = prog,
                UpdatesDir = HostUpdater.UpdatesDirFor(prog),
                HostVersion = host,
                Classic = true,
                Trusted = TestKey(),
                Download = u => { rig.Fetched.Add(u); return rig.Zip; },
                RunInstaller = d => rig.Installed.Add(d),
                ServiceState = () => rig.Service,
                Now = () => rig.Clock,
            };
            return rig;
        }

        public static void All(Runner r)
        {
            r.Run("host update: a classic install on 0.9.5 whose core passed 0.9.6's health gate fetches the signed package beside the manifest, unpacks it into the updates folder and starts its installer", () =>
            {
                var g = Make();
                var res = g.U.Run();
                Assert.Equal("installing", res.State, res.Why ?? "state");
                Assert.Equal("0.9.6", res.Target, "target");
                Assert.Equal("https://abc.public.blob.vercel-storage.com/server-releases/0.9.6/GoldFlowServer-classic.zip", g.Fetched.Single().ToString(), "the store, beside the manifest");
                var target = Path.Combine(g.Env.UpdatesDir, "0.9.6");
                Assert.Equal(target, g.Installed.Single(), "the installer of the new folder");
                Assert.Equal("# test install 0.9.6\n", File.ReadAllText(Path.Combine(target, "install.ps1")), "unpacked");
                Assert.True(File.Exists(Path.Combine(target, "app", "core.mjs")), "its app");
                Assert.True(!File.Exists(target + ".zip"), "the zip itself is not kept");
                Assert.Equal("old exe", File.ReadAllText(Path.Combine(g.Env.UpdatesDir, "0.9.5", "GoldFlowServer.exe")), "a copy of what ran, to go back to");
                Assert.Contains("\"installing\"", File.ReadAllText(g.U.StateFile), "the state file");
                Assert.Equal("{\"state\":\"installing\",\"target\":\"0.9.6\"}", HostUpdater.HelloPart(g.Env.UpdatesDir), "the hello's part");
            });

            r.Run("host update: the next run on the new host with its service running keeps it, and removes older copies", () =>
            {
                var g = Make();
                g.U.Run();
                Directory.CreateDirectory(Path.Combine(g.Env.UpdatesDir, "0.9.1"));
                g.Env.HostVersion = "0.9.6";
                var res = g.U.Run();
                Assert.Equal("good", res.State, "kept");
                Assert.True(!Directory.Exists(Path.Combine(g.Env.UpdatesDir, "0.9.1")), "an older copy goes");
                Assert.True(Directory.Exists(Path.Combine(g.Env.UpdatesDir, "0.9.5")), "the one before stays");
                Assert.Equal(1, g.Installed.Count, "no second install");
                Assert.Equal("up-to-date", g.U.Run().State, "then nothing to do");
            });

            r.Run("host update: the new host's service not running after 10 minutes installs the copy before again, and that version is held", () =>
            {
                var g = Make();
                g.U.Run();
                g.Env.HostVersion = "0.9.6";
                g.Service = "stopped";
                g.Clock = g.Clock.AddMinutes(3);
                Assert.Equal("installing", g.U.Run().State, "still settling");
                g.Clock = g.Clock.AddMinutes(10);
                var res = g.U.Run();
                Assert.Equal("rolled-back", res.State, "back");
                Assert.Equal(Path.Combine(g.Env.UpdatesDir, "0.9.5"), g.Installed.Last(), "the copy before");
                g.Env.HostVersion = "0.9.5";
                g.Service = "running";
                Assert.Equal("held", g.U.Run().State, "not tried again");
                Assert.Equal(2, g.Installed.Count, "no third install");
            });

            r.Run("host update: an install that did not replace the program is tried again, three times at most", () =>
            {
                var g = Make();
                for (var i = 0; i < 3; i++)
                {
                    Assert.Equal("installing", g.U.Run().State, "attempt " + (i + 1));
                    g.Clock = g.Clock.AddMinutes(11);
                }
                Assert.Equal("held", g.U.Run().State, "then held");
                Assert.Equal(3, g.Installed.Count, "three installs");
            });

            r.Run("host update: a package whose sha256 is not the signed manifest's is not written and not run", () =>
            {
                var g = Make();
                g.Zip = g.Zip.Concat(new byte[] { 0 }).ToArray();
                var res = g.U.Run();
                Assert.Equal("failed", res.State, "refused");
                Assert.Contains("bytes, the manifest says", res.Why, "why");
                Assert.Equal(0, g.Installed.Count, "nothing installed");
                Assert.True(!Directory.Exists(Path.Combine(g.Env.UpdatesDir, "0.9.6")), "nothing unpacked");
                var same = (byte[])File.ReadAllBytes(Path.Combine(Fixtures, "with-host", "GoldFlowServer-classic.zip")).Clone();
                same[same.Length - 30] ^= 1;
                g.Zip = same;
                Assert.Contains("sha256", g.U.Run().Why, "same size, another sha256");
            });

            r.Run("host update: nothing while the core release is on trial, for the MSIX package, for an older or the same version, or without the store's address", () =>
            {
                Assert.Equal("waiting", Make("trial").U.Run().State, "trial");
                var msix = Make();
                msix.Env.Classic = false;
                Assert.Equal("not-classic", msix.U.Run().State, "msix");
                Assert.Equal("up-to-date", Make(host: "0.9.6").U.Run().State, "same");
                Assert.Equal("up-to-date", Make(host: "1.0.0").U.Run().State, "never back down");
                var nosrc = Make(source: false);
                Assert.Equal("no-source", nosrc.U.Run().State, "no source");
                Assert.Equal(0, nosrc.Fetched.Count, "nothing fetched");
            });

            r.Run("host update: a manifest changed in the service's folder after it was staged is refused (the signature is checked again)", () =>
            {
                var g = Make();
                var mf = Path.Combine(g.Env.DataDir, "versions", "0.9.6", "manifest.json");
                File.WriteAllText(mf, File.ReadAllText(mf).Replace("\"normal\"", "\"critical\""));
                var res = g.U.Run();
                Assert.Equal("failed", res.State, "refused");
                Assert.Contains("does not verify", res.Why, "why");
                Assert.Equal(0, g.Fetched.Count, "nothing fetched");
            });

            r.Run("host update: the store address is saved only for the release store and a staged version; a release with no package says so", () =>
            {
                var g = Make(source: false);
                HostUpdater.SaveSource(g.Env.DataDir, "0.9.6", "https://evil.example.com/server-releases/0.9.6/manifest.json");
                Assert.Equal("no-source", g.U.Run().State, "another host is not saved");
                HostUpdater.SaveSource(g.Env.DataDir, "0.9.7", Store);
                Assert.True(!Directory.Exists(Path.Combine(g.Env.DataDir, "versions", "0.9.7")), "no folder made for a version not staged");
                var data = PortableTests.Temp();
                var store = new UpdateStore(data, TestKey(), "0.9.0");
                var r1 = Path.Combine(Fixtures, "r1");
                store.Stage(p => File.ReadAllBytes(Path.Combine(r1, p.Replace('/', Path.DirectorySeparatorChar))));
                store.Activate("0.9.1", DateTimeOffset.Now);
                store.MarkGood(DateTimeOffset.Now);
                HostUpdater.SaveSource(data, "0.9.1", Store.Replace("0.9.6", "0.9.1"));
                g.Env.DataDir = data;
                g.Env.HostVersion = "0.9.0";
                Assert.Equal("no-package", g.U.Run().State, "a release from before 0.24.0");
            });

            r.Run("profile from the site (15.12, GOLD-SERVER's roles page had no CI role): a server.json saved without the profile takes the site's; nothing else changes", () =>
            {
                var saved = "{\n  \"serverId\": \"65d03686\",\n  \"site\": \"https://gold-mes.vercel.app\",\n  \"kind\": \"plant\",\n  \"profile\": null,\n  \"plantName\": \"x\"\n}\n";
                var next = GoldFlow.Server.Setup.SetupRun.WithProfile(saved, "gold-server");
                Assert.NotNull(next, "filled in");
                var o = Json.ParseObject(next);
                Assert.Equal("gold-server", Json.Str(o, "profile"), "the site's profile");
                Assert.Equal("65d03686", Json.Str(o, "serverId"), "the rest kept");
                Assert.Equal("https://gold-mes.vercel.app", Json.Str(o, "site"), "the site kept");
                Assert.Equal(null, GoldFlow.Server.Setup.SetupRun.WithProfile(next, "gold-server"), "the same: no write");
                Assert.Equal(null, GoldFlow.Server.Setup.SetupRun.WithProfile(saved, "no-such-profile"), "not a catalog profile");
                Assert.Equal(null, GoldFlow.Server.Setup.SetupRun.WithProfile(saved, null), "the site sent none");
                Assert.Equal(null, GoldFlow.Server.Setup.SetupRun.WithProfile("{}", "gold-server"), "not paired");
                var role = GoldFlow.Server.Setup.Catalog.Role("ci");
                Assert.True(!GoldFlow.Server.Setup.RolePlan.Shown(role, "plant", null), "ci hidden without a profile");
                Assert.True(GoldFlow.Server.Setup.RolePlan.Shown(role, "plant", Json.Str(o, "profile")), "ci shown once the profile is in");
            });

            r.Run("a release older than this host's own bundle is not run (15.12 MAIN SERVER: core 0.22.0 on host 0.24.1); the same or newer is", () =>
            {
                var data = PortableTests.Temp();
                var r1 = Path.Combine(Fixtures, "r1");
                var old = new UpdateStore(data, TestKey(), "0.9.0");
                old.Stage(p => File.ReadAllBytes(Path.Combine(r1, p.Replace('/', Path.DirectorySeparatorChar))));
                old.Activate("0.9.1", DateTimeOffset.Now);
                old.MarkGood(DateTimeOffset.Now);
                Assert.Equal("0.9.1", old.Resolve("pkg").Version, "host 0.9.0: release 0.9.1 runs");
                Assert.Equal("0.9.1", new UpdateStore(data, TestKey(), "0.9.1").Resolve("pkg").Version, "host 0.9.1: the same release runs");
                var newer = new UpdateStore(data, TestKey(), "0.9.5").Resolve("pkg");
                Assert.Equal("pkg", newer.AppDir, "host 0.9.5: its own bundle");
                Assert.Equal(null, newer.Version, "reported as the host's version");
                Assert.Equal(null, newer.Refused, "not a red line");
            });

            r.Run("host update: classic is Program Files\\GOLD FLOW Server, not the package's WindowsApps folder; the updates folder sits beside it", () =>
            {
                Assert.True(HostUpdater.IsClassic(@"C:\Program Files\GOLD FLOW Server"), "classic");
                Assert.True(HostUpdater.IsClassic(@"C:\Program Files\GOLD FLOW Server\"), "trailing slash");
                Assert.True(!HostUpdater.IsClassic(@"C:\Program Files\WindowsApps\GoldFlow.Server_0.22.0.0_x64__abc"), "msix");
                Assert.True(!HostUpdater.IsClassic(@"C:\dev\gold-flow-server\host\bin"), "a build folder");
                Assert.Equal(null, HostUpdater.HelloPart(PortableTests.Temp()), "no file, no part");
            });
        }
    }
}
