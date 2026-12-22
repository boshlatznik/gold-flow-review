using System;
using System.Collections.Generic;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The folders' DACL (docs/specs/gold-flow-server.md §11). On GOLD-SERVER on 1.12.2026, `icacls … /T` after `/inheritance:r` left
    /// files with EMPTY DACLs. So: no icacls at all. The setup sets one protected DACL, written as SDDL, on each ROOT folder only
    /// (%ProgramData%\GOLD FLOW Server and the data folder); every child inherits it from there, and nothing walks the tree to set ACLs.
    /// AclCheck reads every file back at each start and in the self-test.
    ///
    /// The account: a packaged service (desktop6:Service) runs as LocalService, NetworkService or LocalSystem; MSIX has no virtual
    /// account (NT SERVICE\…). GoldFlowServer runs as LocalService, the least of the three, and that is the SID granted here.
    /// </summary>
    public static class RootDacl
    {
        public static readonly SecurityIdentifier LocalService = new SecurityIdentifier(WellKnownSidType.LocalServiceSid, null);

        /// <summary>Modify, without the rights to change the DACL or the owner (FILE_GENERIC_READ|WRITE|EXECUTE|DELETE).</summary>
        public const string ModifyMask = "0x1301bf";

        /// <summary>
        /// P = protected (nothing inherited from ProgramData or the drive root, so "Users" and "Everyone" do not come along), AI = children
        /// inherit automatically, OICI = files and folders. SYSTEM and Administrators full, the service account modify. Nobody else.
        /// </summary>
        public static string Sddl(SecurityIdentifier serviceAccount)
        {
            return "D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;" + ModifyMask + ";;;" + serviceAccount.Value + ")";
        }

        /// <summary>The SIDs every file and folder under a root must allow (AclCheck).</summary>
        public static IList<SecurityIdentifier> Required(SecurityIdentifier serviceAccount)
        {
            return new[] { AclCheck.LocalSystem, AclCheck.Administrators, serviceAccount };
        }

        /// <summary>Create the root if needed and set its DACL (this one folder; the children inherit). Windows only, elevated.</summary>
        public static void Apply(string root, SecurityIdentifier serviceAccount)
        {
            Directory.CreateDirectory(root);
            var ds = new DirectorySecurity();
            ds.SetSecurityDescriptorSddlForm(Sddl(serviceAccount), AccessControlSections.Access);
            Directory.SetAccessControl(root, ds);
        }
    }
}
