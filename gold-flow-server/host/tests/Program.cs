using System;

namespace GoldFlow.Server.Tests
{
    public static class Program
    {
        public static int Main()
        {
            var r = new Runner();
            PortableTests.All(r);
            SetupTests.All(r);
            UpdateTests.All(r);
            HostUpdaterTests.All(r);
            SiteTests.All(r);
            CutoverTests.All(r);
            ErpTests.All(r);
            DiscoveryTests.All(r);
            PrintTests.All(r);
            PrinterInstallTests.All(r);
            OfflineTests.All(r);
            LocalNeedsTests.All(r);
            LocalNeedsTests.Copies(r);
            LocalNeedsTests.Backup(r);
            CiRunnerTests.All(r);
            RolesRequestTests.All(r);
            WizardQaTests.All(r);
            var windows = Environment.OSVersion.Platform == PlatformID.Win32NT;
            if (windows) WindowsTests.All(r);
            else if (Environment.GetEnvironmentVariable("GF_REQUIRE_WINDOWS") == "1")
                r.Run("the Windows tests ran", () => { throw new Exception("GF_REQUIRE_WINDOWS=1 but this is not Windows"); });
            else Console.WriteLine("(not Windows: the Job Object, pipe, Event Log and service tests run on the Windows CI job)");
            return r.Finish();
        }
    }
}
