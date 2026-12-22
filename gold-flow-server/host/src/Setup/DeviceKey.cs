using System;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The device key (docs/specs/gold-flow-server.md §3): ECDSA P-256 in Windows CNG, Microsoft Software Key Storage Provider, a machine
    /// key, NOT exportable, readable by SYSTEM, Administrators and the service account only. The site keeps its public half (SPKI); the
    /// service signs the site's nonce with it every hour for a 1-hour token. No secret is stored on either side, and a copied disk image
    /// cannot act as this server elsewhere.
    /// </summary>
    public static class DeviceKey
    {
        public const string KeyName = "GOLD FLOW Server device";

        /// <summary>SubjectPublicKeyInfo of an EC P-256 key, all but the 64 bytes of X and Y (RFC 5480).</summary>
        static readonly byte[] SpkiPrefix =
        {
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01,
            0x07, 0x03, 0x42, 0x00, 0x04,
        };

        /// <summary>BCRYPT_ECDSA_PUBLIC_P256_MAGIC, "ECS1"</summary>
        public const int P256PublicMagic = 0x31534345;

        /// <summary>The SPKI (DER) of a CNG ECCPUBLICBLOB: { magic, cbKey = 32, X[32], Y[32] }.</summary>
        public static byte[] SpkiFromEccPublicBlob(byte[] blob)
        {
            if (blob == null || blob.Length != 8 + 64) throw new ArgumentException("not a P-256 public blob");
            if (BitConverter.ToInt32(blob, 0) != P256PublicMagic || BitConverter.ToInt32(blob, 4) != 32) throw new ArgumentException("not a P-256 public blob");
            var spki = new byte[SpkiPrefix.Length + 64];
            Buffer.BlockCopy(SpkiPrefix, 0, spki, 0, SpkiPrefix.Length);
            Buffer.BlockCopy(blob, 8, spki, SpkiPrefix.Length, 64);
            return spki;
        }

        /// <summary>The DACL of the key: SYSTEM and Administrators all, the service account read (to sign); nobody else.</summary>
        public static string KeySddl(SecurityIdentifier serviceAccount)
        {
            return "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;" + serviceAccount.Value + ")";
        }

        /// <summary>The message the site checks (src/lib/mes/gold-server.server.ts tokenMessage).</summary>
        public static byte[] TokenMessage(string serverId, string nonce)
        {
            return new UTF8Encoding(false).GetBytes("gold-flow-server/token\n" + serverId + "\n" + nonce);
        }

        /// <summary>A new key for a new pairing (re-pairing = a new key, spec §3). The previous key of this name is replaced.</summary>
        public static CngKey Create(SecurityIdentifier serviceAccount)
        {
            if (CngKey.Exists(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey))
                using (var old = CngKey.Open(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey)) old.Delete();
            var p = new CngKeyCreationParameters
            {
                Provider = CngProvider.MicrosoftSoftwareKeyStorageProvider,
                KeyCreationOptions = CngKeyCreationOptions.MachineKey,
                ExportPolicy = CngExportPolicies.None,
                KeyUsage = CngKeyUsages.Signing,
            };
            var key = CngKey.Create(CngAlgorithm.ECDsaP256, KeyName, p);
            var sd = new RawSecurityDescriptor(KeySddl(serviceAccount));
            var bytes = new byte[sd.BinaryLength];
            sd.GetBinaryForm(bytes, 0);
            // NCRYPT_SECURITY_DESCR_PROPERTY with DACL_SECURITY_INFORMATION (4), on the finalized key: the service account may sign
            key.SetProperty(new CngProperty("Security Descr", bytes, (CngPropertyOptions)4));
            return key;
        }

        public static CngKey Open()
        {
            if (!CngKey.Exists(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey)) return null;
            return CngKey.Open(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey);
        }

        public static string PublicKeyBase64(CngKey key)
        {
            return Convert.ToBase64String(SpkiFromEccPublicBlob(key.Export(CngKeyBlobFormat.EccPublicBlob)));
        }

        /// <summary>The signature as the site reads it: IEEE P1363 (r‖s, 64 bytes), what CNG gives.</summary>
        public static string Sign(CngKey key, byte[] message)
        {
            using (var ecdsa = new ECDsaCng(key))
                return Convert.ToBase64String(ecdsa.SignData(message, HashAlgorithmName.SHA256));
        }
    }
}
