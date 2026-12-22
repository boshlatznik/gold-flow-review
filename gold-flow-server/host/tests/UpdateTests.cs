using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using GoldFlow.Server.Update;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// Updates of the Node core (docs/specs/gold-flow-server.md §7): the Ed25519 check, the manifest rules, staging, the switch, the
    /// health gate, rollback and the check at every start. The releases in test/fixtures/release are signed by release/manifest.mjs with
    /// a throwaway test key; the compiled release key is the owner's (10.12.2026), so a test release is refused by it.
    /// </summary>
    public static class UpdateTests
    {
        static string Fixtures
        {
            get
            {
                var env = Environment.GetEnvironmentVariable("GF_RELEASE_FIXTURES");
                return env ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "..", "..", "test", "fixtures", "release");
            }
        }

        static byte[] H(string hex) { return Enumerable.Range(0, hex.Length / 2).Select(i => Convert.ToByte(hex.Substring(i * 2, 2), 16)).ToArray(); }

        static IList<byte[]> TestKey() { return new List<byte[]> { Release.ParsePublicKey(File.ReadAllText(Path.Combine(Fixtures, "test-key.pub"))) }; }

        static Func<string, byte[]> From(string release)
        {
            var dir = Path.Combine(Fixtures, release);
            return p => File.ReadAllBytes(Path.Combine(dir, p.Replace('/', Path.DirectorySeparatorChar)));
        }

        static UpdateStore Store(out string data, string host = "0.3.0")
        {
            data = PortableTests.Temp();
            return new UpdateStore(data, TestKey(), host);
        }

        public static void All(Runner r)
        {
            r.Run("ed25519: RFC 8032 test vectors 1 and 2 verify; one changed bit or another message does not", () =>
            {
                var pk1 = H("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
                var s1 = H("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
                Assert.True(Ed25519.Verify(pk1, new byte[0], s1), "vector 1");
                var pk2 = H("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
                var s2 = H("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00");
                Assert.True(Ed25519.Verify(pk2, new byte[] { 0x72 }, s2), "vector 2");
                Assert.True(!Ed25519.Verify(pk2, new byte[] { 0x73 }, s2), "another message");
                var bad = (byte[])s2.Clone();
                bad[40] ^= 1;
                Assert.True(!Ed25519.Verify(pk2, new byte[] { 0x72 }, bad), "a changed bit in s");
                Assert.True(!Ed25519.Verify(pk1, new byte[] { 0x72 }, s2), "another key");
                Assert.True(!Ed25519.Verify(pk1, new byte[0], new byte[63]), "a short signature");
            });

            r.Run("release key: the owner's key is compiled in (10.12.2026); a release signed by the test key is refused; with no key, every release is refused", () =>
            {
                Assert.Equal(1, Release.CompiledKeys().Count, "one compiled key");
                Assert.Equal("PaxmP2YGR9GDa2qbjF8CKvovqoarE96eMHuobz95V9Q=", Convert.ToBase64String(Release.CompiledKeys()[0]), "the owner's release key");
                var refused = "";
                try { Release.Verify(From("r1")("manifest.json"), Encoding.UTF8.GetString(From("r1")("manifest.sig")), Release.CompiledKeys()); }
                catch (ReleaseException e) { refused = e.Message; }
                Assert.True(refused.Length > 0, "the test release is not signed by the release key");
                var none = "";
                try { Release.Verify(From("r1")("manifest.json"), Encoding.UTF8.GetString(From("r1")("manifest.sig")), new List<byte[]>()); }
                catch (ReleaseException e) { none = e.Message; }
                Assert.Contains("no release key", none, "no key: refused");
            });

            r.Run("manifest: Node's signature verifies here; a changed byte, another key or a forbidden file is refused", () =>
            {
                var bytes = From("r1")("manifest.json");
                var sig = Encoding.UTF8.GetString(From("r1")("manifest.sig"));
                var m = Release.Verify(bytes, sig, TestKey());
                Assert.Equal("0.9.1", m.Version, "version");
                Assert.Equal(3, m.Files.Count, "files");
                var changed = (byte[])bytes.Clone();
                changed[changed.Length - 3] ^= 1;
                Func<Action, string> why = a => { try { a(); return null; } catch (ReleaseException e) { return e.Message; } };
                Assert.Contains("does not verify", why(() => Release.Verify(changed, sig, TestKey())), "changed byte");
                Assert.Contains("does not verify", why(() => Release.Verify(bytes, sig, new List<byte[]> { new byte[32] })), "another key");
                var hb = From("hashavshevet");
                Assert.Contains("may not be in a release", why(() => Release.Verify(hb("manifest.json"), Encoding.UTF8.GetString(hb("manifest.sig")), TestKey())), "Hashavshevet, even signed");
            });

            r.Run("stage: every file checked, then one rename; a changed file or a host too old leaves nothing behind", () =>
            {
                string data;
                var store = Store(out data);
                Assert.Equal("0.9.1", store.Stage(From("r1")), "staged");
                Assert.Null(store.Check("0.9.1"), "verifies on disk");
                var tampered = From("r2");
                Func<string, byte[]> evil = p => p == "files/core.mjs" ? Encoding.UTF8.GetBytes("evil()") : tampered(p);
                var refused = "";
                try { store.Stage(evil); } catch (ReleaseException e) { refused = e.Message; }
                Assert.Contains("core.mjs", refused, "a changed file");
                Assert.True(!Directory.Exists(store.VersionDir("0.9.2")) && !Directory.Exists(store.VersionDir("0.9.2") + ".part"), "nothing left");
                refused = "";
                try { store.Stage(From("new-host")); } catch (ReleaseException e) { refused = e.Message; }
                Assert.Contains("needs host 9.0.0", refused, "minHost");
            });

            r.Run("switch, trial, good; rollback goes to the one before; only two releases are kept", () =>
            {
                string data;
                var store = Store(out data);
                var package = Path.Combine(data, "package-app");
                Assert.Equal(package, store.Resolve(package).AppDir, "the package's own bundle before any release");
                store.Activate(store.Stage(From("r1")), DateTimeOffset.Now, new[] { "heartbeat" });
                var a = store.Resolve(package);
                Assert.Equal("0.9.1", a.Version, "runs 0.9.1");
                Assert.Equal("trial", a.State, "on trial");
                Assert.Equal("heartbeat", string.Join(",", store.Expected()), "the gate waits for the modules healthy before");
                store.MarkGood(DateTimeOffset.Now);
                Assert.Equal("good", store.Resolve(package).State, "good");
                store.Activate(store.Stage(From("r2")), DateTimeOffset.Now);
                store.Activate(store.Stage(From("r3")), DateTimeOffset.Now);
                Assert.True(!Directory.Exists(store.VersionDir("0.9.1")), "0.9.1 removed: two kept");
                Assert.True(Directory.Exists(store.VersionDir("0.9.2")), "the one before kept");
                Assert.Equal("0.9.2", store.Rollback("test", DateTimeOffset.Now), "back to 0.9.2");
                Assert.Equal("0.9.2", store.Resolve(package).Version, "runs 0.9.2");
                Assert.Contains("0.9.3: test", Json.Str(store.Current(), "lastRollback"), "said why");
                Assert.Null(store.Rollback("again", DateTimeOffset.Now), "no release before: the package's own");
                Assert.Equal(package, store.Resolve(package).AppDir, "the package's bundle runs");
            });

            r.Run("every start: a changed or extra file in the active release is not run; the package's own bundle is, and it is said", () =>
            {
                string data;
                var store = Store(out data);
                store.Activate(store.Stage(From("r1")), DateTimeOffset.Now);
                var core = Path.Combine(store.VersionDir("0.9.1"), "app", "core.mjs");
                File.AppendAllText(core, "\nrunAnything();\n");
                var a = store.Resolve("PKG");
                Assert.Equal("PKG", a.AppDir, "not run");
                Assert.Contains("core.mjs", a.Refused, "said why");
                store = Store(out data);
                store.Activate(store.Stage(From("r1")), DateTimeOffset.Now);
                File.WriteAllText(Path.Combine(store.VersionDir("0.9.1"), "app", "modules", "extra.mjs"), "x");
                Assert.Contains("does not list", store.Resolve("PKG").Refused, "an extra file");
                var signed = Path.Combine(store.VersionDir("0.9.1"), "manifest.json");
                File.Delete(Path.Combine(store.VersionDir("0.9.1"), "app", "modules", "extra.mjs"));
                File.WriteAllText(signed, File.ReadAllText(signed).Replace("\"normal\"", "\"critical\""));
                Assert.Contains("does not verify", store.Resolve("PKG").Refused, "a changed manifest");
            });

            r.Run("health gate: healthy when every module healthy before is healthy again; a restarting one is a failure; else wait", () =>
            {
                Func<string, string> st = mods => "{\"t\":\"state\",\"core\":{},\"modules\":{" + mods + "}}";
                Assert.Equal("healthy", HealthGate.Judge(st("\"heartbeat\":{\"state\":\"running\"},\"whatsapp\":{\"state\":\"waiting-scan\"}"), new[] { "heartbeat", "whatsapp" }), "healthy");
                Assert.Equal("unhealthy", HealthGate.Judge(st("\"heartbeat\":{\"state\":\"restarting\"}"), new[] { "heartbeat" }), "restarting");
                Assert.Equal("waiting", HealthGate.Judge(st("\"heartbeat\":{\"state\":\"starting\"}"), new[] { "heartbeat" }), "starting");
                Assert.Equal("waiting", HealthGate.Judge(null, new[] { "heartbeat" }), "no state yet");
                Assert.Equal("heartbeat", string.Join(",", HealthGate.HealthyModules(st("\"heartbeat\":{\"state\":\"running\"},\"print\":{\"state\":\"restarting\"}"))), "only the healthy ones are expected back");
                Assert.Equal(5, (int)HealthGate.Window.TotalMinutes, "5 minutes");
            });

            r.Run("health gate: a module's own working state counts as healthy (print backup, kiosk listening, monitor watching), so MAIN does not roll back every update", () =>
            {
                Func<string, string> st = mods => "{\"t\":\"state\",\"core\":{},\"modules\":{" + mods + "}}";
                var before = st("\"print\":{\"state\":\"backup\"},\"kiosk\":{\"state\":\"listening\"},\"monitor\":{\"state\":\"watching\"},\"lumen\":{\"state\":\"standby\"},\"backup\":{\"state\":\"waiting-token\"},\"erp\":{\"state\":\"failed\"}");
                var expected = HealthGate.HealthyModules(before);
                Assert.Equal("print,kiosk,monitor,lumen,backup", string.Join(",", expected), "every working state is expected back; a failed one is not");
                Assert.Equal("healthy", HealthGate.Judge(before, expected), "the same states after the restart pass the gate");
                var after = st("\"print\":{\"state\":\"backup\"},\"kiosk\":{\"state\":\"starting\"},\"monitor\":{\"state\":\"watching\"},\"lumen\":{\"state\":\"error\"}");
                Assert.Equal("waiting", HealthGate.Judge(after, expected), "starting / error / missing: wait");
                Assert.Equal("kiosk=starting, lumen=error, backup=none", string.Join(", ", HealthGate.NotHealthy(after, expected)), "the rollback names what held it back");
                Assert.Equal("waiting", HealthGate.Judge(st("\"whatsapp\":{\"state\":\"connecting\"}"), new[] { "whatsapp" }), "connecting is not up yet");
            });

            r.Run("source: only the release store over HTTPS (127.0.0.1 for tests), and only a manifest.json", () =>
            {
                Assert.Null(Release.CheckSource("https://abc123.public.blob.vercel-storage.com/server-releases/0.3.0/manifest.json"), "the store");
                Assert.Null(Release.CheckSource("http://127.0.0.1:8123/r/manifest.json"), "loopback");
                Assert.Contains("not https", Release.CheckSource("http://abc.public.blob.vercel-storage.com/x/manifest.json"), "http");
                Assert.Contains("not the release store", Release.CheckSource("https://evil.example.com/manifest.json"), "another host");
                Assert.Contains("not a manifest", Release.CheckSource("https://abc.public.blob.vercel-storage.com/x/core.mjs"), "not a manifest");
            });

            r.Run("the core asks for a release with an update line; the host is called with its manifest URL", () =>
            {
                var core = new NodeCore(HostOptions.Parse(new[] { "service", "--data-dir", PortableTests.Temp() }, PortableTests.Temp()), null, null);
                string asked = null;
                core.UpdateRequested = u => asked = u;
                core.OnLine("{\"t\":\"update\",\"manifestUrl\":\"https://x.public.blob.vercel-storage.com/server-releases/1.0.0/manifest.json\"}");
                Assert.Contains("/1.0.0/manifest.json", asked, "asked");
                core.OnLine("{\"t\":\"update\",");
            });

            r.Run("release key file: one key, two while rotating, none for \"none\"; a line that is not a key is refused", () =>
            {
                var a = Convert.ToBase64String(Enumerable.Range(1, 32).Select(i => (byte)i).ToArray());
                var b = Convert.ToBase64String(Enumerable.Range(2, 32).Select(i => (byte)i).ToArray());
                Assert.Equal(0, Release.ParsePublicKeys("# comment\nnone\n").Count, "none");
                Assert.Equal(2, Release.ParsePublicKeys("# c\n" + a + "\r\n" + b + "\n").Count, "two while rotating");
                var threw = false;
                try { Release.ParsePublicKeys("AAAA\n"); } catch (FormatException) { threw = true; }
                Assert.True(threw, "not 32 bytes");
            });

            r.Run("versions: compared as numbers", () =>
            {
                Assert.True(Release.Compare("0.10.0", "0.9.9") > 0 && Release.Compare("1.2.3", "1.2.3") == 0 && Release.Compare("0.3.0", "0.3.1") < 0, "compare");
            });
        }
    }
}
