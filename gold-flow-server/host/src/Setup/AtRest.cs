using System;
using System.Globalization;
using System.IO;
using System.Management;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// 8B (the owner 13.12): are the local copies (backup, files, exports, offline copy) encrypted on the disk? The data folder's drive is read
    /// for BitLocker (WMI Win32_EncryptableVolume: administrators only, so the setup reads it and keeps the answer in config\at-rest.json;
    /// the service reports that answer in hello as status.security). "on", "encrypting", "off", or "unknown" when it cannot be read.
    /// </summary>
    public static class AtRest
    {
        public static string File(HostOptions o) { return Path.Combine(o.ConfigDir, "at-rest.json"); }

        /// <summary>"D:" of a local folder, or null (a share, or no folder)</summary>
        public static string DriveOf(string dir)
        {
            if (string.IsNullOrEmpty(dir) || dir.Length < 2 || dir[1] != ':' || !char.IsLetter(dir[0])) return null;
            return char.ToUpperInvariant(dir[0]) + ":";
        }

        /// <summary>Win32_EncryptableVolume's ProtectionStatus (1 on) and ConversionStatus (2 encrypting) as one word</summary>
        public static string Word(uint? protection, uint? conversion)
        {
            if (protection == 1) return "on";
            if (conversion == 2) return "encrypting";
            if (protection == 0) return "off";
            return "unknown";
        }

        /// <summary>BitLocker on a drive, through WMI. A drive Windows cannot encrypt is "off"; access denied is "unknown"</summary>
        public static string BitLocker(string drive)
        {
            if (drive == null) return "unknown";
            try
            {
                var scope = new ManagementScope(@"\\.\root\CIMV2\Security\MicrosoftVolumeEncryption");
                var q = new ObjectQuery("SELECT ProtectionStatus, ConversionStatus FROM Win32_EncryptableVolume WHERE DriveLetter = '" + drive + "'");
                using (var s = new ManagementObjectSearcher(scope, q))
                    foreach (ManagementObject v in s.Get())
                        return Word(v["ProtectionStatus"] as uint?, v["ConversionStatus"] as uint?);
                return "off";
            }
            catch (Exception)
            {
                return "unknown";
            }
        }

        public static string Json(string drive, string state, DateTimeOffset at)
        {
            return "{\n  \"drive\": " + Server.Json.Quote(drive) + ",\n  \"bitlocker\": " + Server.Json.Quote(state) + ",\n  \"at\": " +
                Server.Json.Quote(at.ToString("o", CultureInfo.InvariantCulture)) + "\n}\n";
        }

        /// <summary>status.security for hello: { bitlocker, drive, at } as the setup last read it, or null</summary>
        public static string HelloPart(HostOptions o)
        {
            try
            {
                var j = Server.Json.ParseObject(ConfigFile.Read(File(o)));
                var state = Server.Json.Str(j, "bitlocker");
                if (state != "on" && state != "encrypting" && state != "off" && state != "unknown") return null;
                return "{\"bitlocker\":" + Server.Json.Quote(state) + ",\"drive\":" + Server.Json.Quote(DriveOf(Server.Json.Str(j, "drive")) ?? "") + ",\"at\":" + Server.Json.Quote(Server.Json.Str(j, "at")) + "}";
            }
            catch (Exception) { return null; }
        }
    }
}
