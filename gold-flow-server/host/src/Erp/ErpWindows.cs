using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
using System.ServiceProcess;
using Microsoft.Win32;

namespace GoldFlow.Server.Erp
{
    /// <summary>Discovery's reads on Windows: the registry (read-only keys), the Service Control Manager (a state) and file metadata.</summary>
    public sealed class WindowsErpSource : IErpSource
    {
        static RegistryKey Open(string path, bool wow64)
        {
            var hive = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, wow64 ? RegistryView.Registry32 : RegistryView.Registry64);
            return hive.OpenSubKey(path, false);
        }

        public IList<string> SubKeys(string path, bool wow64)
        {
            using (var k = Open(path, wow64)) return k == null ? new List<string>() : k.GetSubKeyNames().ToList();
        }

        public string Value(string path, string name, bool wow64)
        {
            using (var k = Open(path, wow64))
            {
                // GetValueKind throws for a value that is not there (most uninstall entries have no Publisher or InstallLocation)
                if (k == null || !k.GetValueNames().Contains(name, StringComparer.OrdinalIgnoreCase)) return null;
                var kind = k.GetValueKind(name);
                if (kind != RegistryValueKind.String && kind != RegistryValueKind.ExpandString) return null;
                return k.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
            }
        }

        public IList<string> ValueNames(string path, bool wow64)
        {
            using (var k = Open(path, wow64)) return k == null ? new List<string>() : k.GetValueNames().ToList();
        }

        public string ServiceState(string name)
        {
            try
            {
                using (var sc = new ServiceController(name)) return sc.Status.ToString();
            }
            catch (InvalidOperationException) { return null; }
        }

        public ErpFile FileInfo(string path)
        {
            var fi = new FileInfo(path);
            if (!fi.Exists) return null;
            string version = null;
            try { version = FileVersionInfo.GetVersionInfo(path).FileVersion; } catch (Exception) { }
            return new ErpFile { Path = fi.FullName, Size = fi.Length, Modified = fi.LastWriteTime.ToString("s", CultureInfo.InvariantCulture), Version = version };
        }
    }

    /// <summary>
    /// The Windows account of the ERP service (docs/specs/gold-flow-server.md §2, "The Hashavshevet identity"): its SID, a new local
    /// account `goldflow-erp` when that is the choice, and the "Log on as a service" right. Elevated (the setup). The password is only
    /// ever in a SecureString here, and goes to the account and to the Service Control Manager, never to a file, a log or the site.
    /// </summary>
    public static class ErpWindowsAccount
    {
        /// <summary>".\name" and "name" → this computer's name; "DOMAIN\name" and "name@domain" as they are</summary>
        public static SecurityIdentifier Sid(string account)
        {
            var n = account.StartsWith(@".\", StringComparison.Ordinal) ? Environment.MachineName + account.Substring(1) : account;
            return (SecurityIdentifier)new NTAccount(n).Translate(typeof(SecurityIdentifier));
        }

        /// <summary>the name is a Windows account this computer can find (.\name, DOMAIN\name, name@domain)</summary>
        public static bool Exists(string account)
        {
            try { Sid(account); return true; }
            catch (IdentityNotMappedException) { return false; }
            catch (Exception) { return true; }
        }

        /// <summary>
        /// Tries the password (a network logon: no profile is loaded and nothing is started) and returns Windows' error number, 0 when
        /// right. The token is closed at once. One try per click, so a wrong password counts once toward a lockout, like a typed logon.
        /// </summary>
        public static int TryLogon(string account, SecureString password)
        {
            string user = account, domain = null;
            var i = account.IndexOf('\\');
            if (i >= 0) { domain = account.Substring(0, i); user = account.Substring(i + 1); if (domain == ".") domain = Environment.MachineName; }
            var plain = IntPtr.Zero;
            var token = IntPtr.Zero;
            try
            {
                plain = Marshal.SecureStringToGlobalAllocUnicode(password);
                // LOGON32_LOGON_NETWORK (3), LOGON32_PROVIDER_DEFAULT (0)
                if (LogonUser(user, domain, plain, 3, 0, out token)) return 0;
                return Marshal.GetLastWin32Error();
            }
            finally
            {
                if (token != IntPtr.Zero) CloseHandle(token);
                if (plain != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(plain);
            }
        }

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool LogonUser(string user, string domain, IntPtr password, int logonType, int provider, out IntPtr token);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool CloseHandle(IntPtr handle);

        /// <summary>true / false, or null when it cannot be told (a domain that does not answer)</summary>
        public static bool? IsAdministrator(SecurityIdentifier sid)
        {
            try
            {
                using (var ctx = new System.DirectoryServices.AccountManagement.PrincipalContext(System.DirectoryServices.AccountManagement.ContextType.Machine))
                using (var admins = System.DirectoryServices.AccountManagement.GroupPrincipal.FindByIdentity(ctx, System.DirectoryServices.AccountManagement.IdentityType.Sid, AclCheck.Administrators.Value))
                    return admins != null && admins.GetMembers(true).Any(m => m.Sid == sid);
            }
            catch (Exception) { return null; }
        }

        /// <summary>The new local account (or the one made before, with a new password): not an administrator, the password never expires.</summary>
        public static void CreateOrReset(string name, SecureString password)
        {
            var plain = IntPtr.Zero;
            try
            {
                plain = Marshal.SecureStringToGlobalAllocUnicode(password);
                using (var ctx = new System.DirectoryServices.AccountManagement.PrincipalContext(System.DirectoryServices.AccountManagement.ContextType.Machine))
                {
                    var user = System.DirectoryServices.AccountManagement.UserPrincipal.FindByIdentity(ctx, System.DirectoryServices.AccountManagement.IdentityType.SamAccountName, name);
                    var isNew = user == null;
                    if (isNew) user = new System.DirectoryServices.AccountManagement.UserPrincipal(ctx) { SamAccountName = name, Name = name };
                    using (user)
                    {
                        user.Description = "GOLD FLOW Server: the Hashavshevet connector's service account (read-only discovery)";
                        user.PasswordNeverExpires = true;
                        user.Enabled = true;
                        user.SetPassword(Marshal.PtrToStringUni(plain));
                        user.Save();
                        // only on a saved account (Windows refuses it on a new one before the first Save); hardening, not needed to run
                        try
                        {
                            user.UserCannotChangePassword = true;
                            user.Save();
                        }
                        catch (Exception) { }
                    }
                }
            }
            finally
            {
                if (plain != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(plain);
            }
        }

        // ── "Log on as a service" (LSA) ──
        [StructLayout(LayoutKind.Sequential)]
        struct LsaUnicodeString { public ushort Length; public ushort MaximumLength; [MarshalAs(UnmanagedType.LPWStr)] public string Buffer; }

        [StructLayout(LayoutKind.Sequential)]
        struct LsaObjectAttributes { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern uint LsaOpenPolicy(IntPtr systemName, ref LsaObjectAttributes attributes, uint access, out IntPtr policy);
        [DllImport("advapi32.dll", SetLastError = true)]
        static extern uint LsaAddAccountRights(IntPtr policy, byte[] sid, LsaUnicodeString[] rights, uint count);
        [DllImport("advapi32.dll")]
        static extern uint LsaClose(IntPtr policy);
        [DllImport("advapi32.dll")]
        static extern int LsaNtStatusToWinError(uint status);

        const uint PolicyCreateAccount = 0x10;
        const uint PolicyLookupNames = 0x800;
        public const string ServiceLogonRight = "SeServiceLogonRight";

        public static void GrantLogonAsService(SecurityIdentifier sid)
        {
            var attrs = new LsaObjectAttributes { Length = Marshal.SizeOf(typeof(LsaObjectAttributes)) };
            IntPtr policy;
            var st = LsaOpenPolicy(IntPtr.Zero, ref attrs, PolicyCreateAccount | PolicyLookupNames, out policy);
            if (st != 0) throw new Win32Exception(LsaNtStatusToWinError(st));
            try
            {
                var bytes = new byte[sid.BinaryLength];
                sid.GetBinaryForm(bytes, 0);
                var right = new LsaUnicodeString { Buffer = ServiceLogonRight, Length = (ushort)(ServiceLogonRight.Length * 2), MaximumLength = (ushort)((ServiceLogonRight.Length + 1) * 2) };
                st = LsaAddAccountRights(policy, bytes, new[] { right }, 1);
                if (st != 0) throw new Win32Exception(LsaNtStatusToWinError(st));
            }
            finally
            {
                LsaClose(policy);
            }
        }
    }

    /// <summary>
    /// The GoldFlowErp service in the Service Control Manager: created or updated with its account and password (ChangeServiceConfig,
    /// so the password is kept by Windows in LSA, never by us), Automatic (Delayed Start), restart after 10 s, 30 s, 60 s, the count
    /// reset after a day. Turned off (disabled, stopped) when the role is unticked: never deleted, and the account is never removed.
    /// </summary>
    public static class ErpServiceControl
    {
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr OpenSCManager(string machine, string database, uint access);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr CreateService(IntPtr scm, string name, string display, uint access, uint type, uint start, uint error, string binary, string group, IntPtr tag, string dependencies, string account, IntPtr password);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr OpenService(IntPtr scm, string name, uint access);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool ChangeServiceConfig(IntPtr service, uint type, uint start, uint error, string binary, string group, IntPtr tag, string dependencies, string account, IntPtr password, string display);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool ChangeServiceConfig2(IntPtr service, uint level, ref ServiceDescription info);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool ChangeServiceConfig2(IntPtr service, uint level, ref DelayedAutoStart info);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool ChangeServiceConfig2(IntPtr service, uint level, ref FailureActions info);
        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CloseServiceHandle(IntPtr handle);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct ServiceDescription { public string Description; }
        [StructLayout(LayoutKind.Sequential)]
        struct DelayedAutoStart { public bool Delayed; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct FailureActions { public int ResetPeriod; public string RebootMsg; public string Command; public int Count; public IntPtr Actions; }

        const uint ScManagerAll = 0xF003F;
        const uint ServiceAll = 0xF01FF;
        const uint OwnProcess = 0x10;
        const uint AutoStart = 2;
        const uint Disabled = 4;
        const uint ErrorNormal = 1;
        const uint NoChange = 0xFFFFFFFF;
        const int ErrorServiceExists = 1073;
        const int ErrorServiceDoesNotExist = 1060;

        public const string DisplayName = "GOLD FLOW Hashavshevet";

        /// <summary>The command line the Service Control Manager runs: this exe, the `erp-service` command, and only paths after it.</summary>
        public static string BinaryPath(string exe, IEnumerable<string> extra = null)
        {
            var parts = new List<string> { "\"" + exe + "\"", "erp-service" };
            if (extra != null) parts.AddRange(extra);
            return string.Join(" ", parts);
        }

        /// <summary>Create the service, or set its account, password, command line and start type again. password may be null for a built-in account.</summary>
        public static void Install(string name, string binaryPath, string account, SecureString password)
        {
            var scm = OpenSCManager(null, null, ScManagerAll);
            if (scm == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            var pw = IntPtr.Zero;
            var svc = IntPtr.Zero;
            try
            {
                if (password != null) pw = Marshal.SecureStringToGlobalAllocUnicode(password);
                svc = CreateService(scm, name, DisplayName, ServiceAll, OwnProcess, AutoStart, ErrorNormal, binaryPath, null, IntPtr.Zero, null, account, pw);
                if (svc == IntPtr.Zero)
                {
                    var err = Marshal.GetLastWin32Error();
                    if (err != ErrorServiceExists) throw new Win32Exception(err);
                    svc = OpenService(scm, name, ServiceAll);
                    if (svc == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                    if (!ChangeServiceConfig(svc, OwnProcess, AutoStart, ErrorNormal, binaryPath, null, IntPtr.Zero, null, account, pw, DisplayName))
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                var d = new ServiceDescription { Description = "Hashavshevet connector of GOLD FLOW Server: read-only discovery. Runs as the Hashavshevet account, never as the main service." };
                ChangeServiceConfig2(svc, 1, ref d);
                var delayed = new DelayedAutoStart { Delayed = true };
                ChangeServiceConfig2(svc, 3, ref delayed);
                SetRecovery(svc);
            }
            finally
            {
                if (pw != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(pw);
                if (svc != IntPtr.Zero) CloseServiceHandle(svc);
                CloseServiceHandle(scm);
            }
        }

        /// <summary>restart after 10 s, 30 s and 60 s; the failure count resets after one day (§2)</summary>
        static void SetRecovery(IntPtr svc)
        {
            var delays = new[] { 10000, 30000, 60000 };
            var size = 8;
            var mem = Marshal.AllocHGlobal(size * delays.Length);
            try
            {
                for (var i = 0; i < delays.Length; i++)
                {
                    Marshal.WriteInt32(mem, i * size, 1);
                    Marshal.WriteInt32(mem, i * size + 4, delays[i]);
                }
                var fa = new FailureActions { ResetPeriod = 86400, Count = delays.Length, Actions = mem };
                ChangeServiceConfig2(svc, 2, ref fa);
            }
            finally
            {
                Marshal.FreeHGlobal(mem);
            }
        }

        /// <summary>Only the command line (the package folder moves with every Store update): no account, no password change.</summary>
        public static void SetBinaryPath(string name, string binaryPath)
        {
            Change(name, svc => ChangeServiceConfig(svc, NoChange, NoChange, NoChange, binaryPath, null, IntPtr.Zero, null, null, IntPtr.Zero, null));
        }

        /// <summary>The role was unticked: stop it and set it to Disabled. Its account, its folder and the service entry stay.</summary>
        public static bool Disable(string name)
        {
            try
            {
                using (var sc = new ServiceController(name))
                {
                    if (sc.Status != ServiceControllerStatus.Stopped) { sc.Stop(); sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30)); }
                }
            }
            catch (InvalidOperationException) { return false; }
            Change(name, svc => ChangeServiceConfig(svc, NoChange, Disabled, NoChange, null, null, IntPtr.Zero, null, null, IntPtr.Zero, null));
            return true;
        }

        static void Change(string name, Func<IntPtr, bool> change)
        {
            var scm = OpenSCManager(null, null, ScManagerAll);
            if (scm == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                var svc = OpenService(scm, name, ServiceAll);
                if (svc == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                try
                {
                    if (!change(svc)) throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                finally { CloseServiceHandle(svc); }
            }
            finally { CloseServiceHandle(scm); }
        }

        /// <summary>The service's account and command line as Windows keeps them (HKLM\SYSTEM\CurrentControlSet\Services), or null.</summary>
        public static KeyValuePair<string, string>? Config(string name)
        {
            using (var k = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + name, false))
            {
                if (k == null) return null;
                return new KeyValuePair<string, string>(k.GetValue("ObjectName") as string, k.GetValue("ImagePath", null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string);
            }
        }

        public static bool IsLogonFailure(Exception e)
        {
            for (var x = e; x != null; x = x.InnerException)
            {
                var w = x as Win32Exception;
                // 1069: the service did not start due to a logon failure; 1326: the user name or password is incorrect
                if (w != null && (w.NativeErrorCode == 1069 || w.NativeErrorCode == 1326)) return true;
            }
            return false;
        }

        public static bool IsMissing(Exception e)
        {
            var w = e as Win32Exception;
            return w != null && w.NativeErrorCode == ErrorServiceDoesNotExist;
        }
    }
}
