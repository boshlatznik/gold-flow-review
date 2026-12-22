using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;

namespace GoldFlow.Server
{
    /// <summary>One file or folder whose DACL is wrong.</summary>
    public sealed class AclFinding
    {
        public string Path;
        public string Problem;
        public override string ToString() { return Path + ": " + Problem; }
    }

    /// <summary>
    /// The DACL check at every start and in the self-test (docs/specs/gold-flow-server.md §6, §11). On GOLD-SERVER on 1.12.2026,
    /// `icacls … /T` after `/inheritance:r` left files with EMPTY DACLs: nobody, administrators included, could read them. The program
    /// runs no icacls; the installer sets one protected DACL per root, and this reads back the DACL of every file and folder under it:
    /// red on an empty DACL, on no DACL at all (everyone has full access), or when a SID that must be there has no allow entry.
    /// </summary>
    public static class AclCheck
    {
        public static readonly SecurityIdentifier LocalSystem = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        public static readonly SecurityIdentifier Administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);

        /// <summary>The problem with one security descriptor, or null when it is right.</summary>
        public static string Evaluate(RawSecurityDescriptor sd, IEnumerable<SecurityIdentifier> required)
        {
            if (sd == null) return "no security descriptor could be read";
            var dacl = sd.DiscretionaryAcl;
            if ((sd.ControlFlags & ControlFlags.DiscretionaryAclPresent) == 0 || dacl == null)
                return "no DACL at all: everyone has full access";
            if (dacl.Count == 0)
                return "empty DACL: nobody, administrators included, can open it";
            var allowed = new HashSet<SecurityIdentifier>();
            foreach (GenericAce ace in dacl)
            {
                var common = ace as CommonAce;
                if (common == null || common.AceQualifier != AceQualifier.AccessAllowed) continue;
                // an inherit-only entry is for the children, not for this object
                if ((common.AceFlags & AceFlags.InheritOnly) != 0) continue;
                if (common.AccessMask == 0) continue;
                allowed.Add(common.SecurityIdentifier);
            }
            var missing = required.Where(s => s != null && !allowed.Contains(s)).Distinct().ToList();
            if (missing.Count > 0) return "missing an allow entry for " + string.Join(", ", missing.Select(Name));
            return null;
        }

        public static string Evaluate(string sddl, IEnumerable<SecurityIdentifier> required)
        {
            return Evaluate(new RawSecurityDescriptor(sddl), required);
        }

        /// <summary>A readable name for a SID, and the SID itself.</summary>
        public static string Name(SecurityIdentifier sid)
        {
            try
            {
                return sid.Translate(typeof(NTAccount)).Value + " (" + sid.Value + ")";
            }
            catch (Exception)
            {
                return sid.Value;
            }
        }

        /// <summary>Every file and folder under root (root included), at most max findings.</summary>
        public static List<AclFinding> CheckTree(string root, IList<SecurityIdentifier> required, int max = 50)
        {
            var findings = new List<AclFinding>();
            if (!Directory.Exists(root))
            {
                findings.Add(new AclFinding { Path = root, Problem = "folder is missing" });
                return findings;
            }
            var stack = new Stack<string>();
            stack.Push(root);
            Check(root, true, required, findings);
            while (stack.Count > 0 && findings.Count < max)
            {
                var dir = stack.Pop();
                string[] dirs, files;
                try
                {
                    dirs = Directory.GetDirectories(dir);
                    files = Directory.GetFiles(dir);
                }
                catch (Exception e)
                {
                    findings.Add(new AclFinding { Path = dir, Problem = "cannot list it (" + e.GetType().Name + ": " + e.Message + ")" });
                    continue;
                }
                foreach (var f in files)
                {
                    if (findings.Count >= max) break;
                    Check(f, false, required, findings);
                }
                foreach (var d in dirs)
                {
                    if (findings.Count >= max) break;
                    Check(d, true, required, findings);
                    // a junction (the `current` link) is checked, not followed
                    bool link;
                    try { link = (File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0; }
                    catch (Exception) { link = true; }
                    if (!link) stack.Push(d);
                }
            }
            return findings;
        }

        static void Check(string path, bool isDir, IList<SecurityIdentifier> required, List<AclFinding> findings)
        {
            string problem;
            try
            {
                var sddl = isDir
                    ? Directory.GetAccessControl(path, AccessControlSections.Access).GetSecurityDescriptorSddlForm(AccessControlSections.Access)
                    : File.GetAccessControl(path, AccessControlSections.Access).GetSecurityDescriptorSddlForm(AccessControlSections.Access);
                problem = Evaluate(sddl, required);
            }
            catch (UnauthorizedAccessException)
            {
                // reading a DACL needs READ_CONTROL; an empty DACL grants nobody that, except the owner
                problem = "cannot read its DACL (access denied): an empty or broken DACL";
            }
            catch (Exception e)
            {
                problem = "cannot read its DACL (" + e.GetType().Name + ": " + e.Message + ")";
            }
            if (problem != null) findings.Add(new AclFinding { Path = path, Problem = problem });
        }
    }
}
