using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Ui
{
    /// <summary>
    /// The first-run setup (docs/specs/gold-flow-server.md §1, the owner 1.12: the wizard pages become the app's first run). Hebrew
    /// right-to-left or English. Pages: language → pairing code → roles (with the ticks: network printers, offline page, time source)
    /// → data folder (only when a ticked role keeps data) → Adkanit's folders (only with "ייצוא נוכחות לעדכנית", stage 23) → the
    /// Hashavshevet account (only with "מחבר חשבשבת") → apply and self-test. The code comes before the roles because its kind fixes which roles are offered at all, and its profile pre-ticks them.
    /// </summary>
    public sealed class SetupWizard : Form
    {
        readonly HostOptions o;
        readonly SetupChoice choice = new SetupChoice();
        MachineFacts facts;
        PairResult pair;
        int page;
        bool applied;
        /// <summary>the apply or the self-test is running: "Back" waits for it</summary>
        bool busy;
        /// <summary>the setup was applied at least once in this window (the status window opens after it)</summary>
        bool appliedOnce;
        bool openStatus = true;

        readonly Panel body = new Panel { Dock = DockStyle.Fill, Padding = new Padding(18) };
        readonly FlowLayoutPanel buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(8) };
        readonly Button back = new Button { AutoSize = true };
        readonly Button next = new Button { AutoSize = true };
        readonly Button cancel = new Button { AutoSize = true };
        readonly Label title = new Label { Dock = DockStyle.Top, Height = 44, Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 14f, FontStyle.Bold), Padding = new Padding(18, 12, 18, 0) };

        // page controls kept between rebuilds
        readonly Dictionary<string, CheckBox> roleBoxes = new Dictionary<string, CheckBox>();
        TextBox codeBox, siteBox, dataBox;
        NumericUpDown capBox;
        CheckBox networkBox, statusBox;
        CheckBox offlineBox, timeBox, filesLiveBox, offlineCopyBox, backupLiveBox;
        TextBox backupToken;
        /// <summary>the CI runner's registration token (role ci): only while that role is ticked; never shown again</summary>
        TextBox ciToken;
        RadioButton adkWatch, adkParity, adkLive;
        TextBox adkDrop, adkCompare, adkUser, adkPassword;
        CheckBox adkGrant;
        Label adkResult;
        TextBox offlineCode;
        RadioButton erpExisting, erpNew;
        TextBox erpUser, erpPassword, erpIface;
        TextBox resultBox;
        QrPanel qrPanel;
        Label pairInfo;

        public bool OpenStatusAfter { get { return openStatus && appliedOnce; } }

        /// <summary>
        /// The language picked on the first page when it turns the window's direction (Hebrew ↔ English). A shown modal window can't
        /// change RightToLeftLayout: WinForms recreates its handle and that ends ShowDialog, so the window just closed (the owner 13.12 on
        /// GOLD SERVER, "בחרתי עברית ומיד התוכנה נסגרה"). Instead the wizard closes with DialogResult.Retry and Program opens it
        /// again in that language (nothing is chosen before the first page, so nothing is lost).
        /// </summary>
        public string ReopenIn { get; private set; }

        /// <summary>The widest a line may be: a longer checkbox or radio text wraps instead of making the page scroll sideways.</summary>
        public const int LineWidth = 680;

        public SetupWizard(HostOptions o, string lang)
        {
            this.o = o;
            var saved = SetupRun.Saved(o);
            // "שינוי תפקידים" opens in the language chosen at the first setup, not Windows' own (QA 15.12)
            T.Lang = T.NormalizeLang(lang) ?? T.NormalizeLang(saved != null ? Json.Str(saved, "lang") : null) ?? T.FromWindows();
            choice.Lang = T.Lang;
            SetupRun.FillFromSaved(choice, saved, o);
            // "שינוי תפקידים" and every "run the setup again": the connection made before goes on, no new code (QA 14.12)
            var server = SetupRun.SavedServer(o);
            pair = SetupRun.SavedPair(server, SetupRun.DeviceKeyHere());
            if (pair != null) choice.Site = Json.Str(server, "site");
            Width = 760;
            Height = 600;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            Font = SystemFonts.MessageBoxFont;
            Icon = AppIcon.Get();
            Controls.Add(body);
            Controls.Add(title);
            Controls.Add(buttons);
            buttons.Controls.AddRange(new Control[] { next, back, cancel });
            back.Click += (s, e) =>
            {
                if (busy) return;
                if (page == ApplyIndex) applied = false;
                Go(page - 1, false);
            };
            next.Click += (s, e) => Next();
            cancel.Click += (s, e) => Close();
            facts = Machine.Read();
            // a computer that is already connected opens straight at its roles: no language or code page first, which read as a new
            // install and was cancelled (GOLD SERVER, 14.12). Back still reaches both pages.
            Show(pair != null && pair.Kept ? 2 : 0);
        }

        void Show(int p)
        {
            page = p;
            choice.Lang = T.Lang;
            Text = T.S("app.name") + " – " + T.S("wiz.title");
            RightToLeft = T.Rtl ? RightToLeft.Yes : RightToLeft.No;
            RightToLeftLayout = T.Rtl;
            buttons.FlowDirection = T.Rtl ? FlowDirection.LeftToRight : FlowDirection.RightToLeft;
            back.Text = T.S("wiz.back");
            next.Text = page == ApplyIndex ? T.S("wiz.finish") : T.S("wiz.next");
            cancel.Text = T.S("wiz.cancel");
            // after the apply too (QA 14.12): a wrong Hashavshevet password is fixed by going back to its page; the setup then applies again
            back.Enabled = page > 0 && !busy;
            body.Controls.Clear();
            var flow = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true };
            body.Controls.Add(flow);
            switch (page)
            {
                case 0: LanguagePage(flow); break;
                case 1: PairPage(flow); break;
                case 2: RolesPage(flow); break;
                case 3: DataPage(flow); break;
                case 4: AdkanitPage(flow); break;
                case 5: ErpPage(flow); break;
                default: ApplyPage(flow); break;
            }
            Wrap(flow);
        }

        static Label Para(string text, Color? color = null, bool bold = false)
        {
            var l = new Label { Text = text, AutoSize = true, MaximumSize = new Size(LineWidth, 0), Margin = new Padding(0, 4, 0, 6) };
            if (color.HasValue) l.ForeColor = color.Value;
            if (bold) l.Font = new Font(l.Font, FontStyle.Bold);
            return l;
        }

        void LanguagePage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.lang.title");
            f.Controls.Add(Para(T.S("wiz.lang.body")));
            var he = new RadioButton { Text = "עברית", AutoSize = true, Checked = T.Lang == "he" };
            var en = new RadioButton { Text = "English", AutoSize = true, Checked = T.Lang == "en" };
            he.CheckedChanged += (s, e) => { if (he.Checked) Pick("he"); };
            en.CheckedChanged += (s, e) => { if (en.Checked) Pick("en"); };
            f.Controls.Add(he);
            f.Controls.Add(en);
        }

        void Pick(string lang)
        {
            if (lang == T.Lang) return;
            var turns = (lang == "he") != T.Rtl;
            // after the click's own handler, never inside it: the page is rebuilt (or the window closed) once the radio is done
            BeginInvoke((Action)(() =>
            {
                if (turns && IsHandleCreated)
                {
                    ReopenIn = lang;
                    DialogResult = DialogResult.Retry;
                    Close();
                    return;
                }
                T.Lang = lang;
                Show(0);
            }));
        }

        /// <summary>A checkbox or radio wider than LineWidth gets a fixed width and the height its wrapped text needs.</summary>
        public static void Wrap(Control parent)
        {
            foreach (Control c in parent.Controls)
            {
                if (c is ButtonBase && !(c is Button) && c.AutoSize)
                {
                    var glyph = SystemInformation.MenuCheckSize.Width + 8;
                    var text = TextRenderer.MeasureText(c.Text, c.Font, new Size(LineWidth - glyph, 0), TextFormatFlags.WordBreak);
                    if (text.Width + glyph > LineWidth)
                    {
                        c.AutoSize = false;
                        c.Size = new Size(LineWidth, text.Height + 6);
                    }
                }
                if (c.HasChildren) Wrap(c);
            }
        }

        void PairPage(FlowLayoutPanel f)
        {
            title.Text = T.S(pair != null && pair.Kept ? "wiz.pair.keptTitle" : "wiz.pair.title");
            if (pair != null && pair.Kept) f.Controls.Add(Para(T.S("wiz.pair.kept", PairName(pair), choice.Site), Color.DarkGreen, true));
            f.Controls.Add(Para(T.S(pair != null && pair.Kept ? "wiz.pair.newCode" : "wiz.pair.body", SetupRun.SiteLink(choice.Site, SetupRun.ServersPath))));
            codeBox = new TextBox { Width = 200, Font = new Font(FontFamily.GenericMonospace, 16f), CharacterCasing = CharacterCasing.Upper, MaxLength = 9, Text = choice.Code ?? "", RightToLeft = RightToLeft.No };
            f.Controls.Add(codeBox);
            f.Controls.Add(Para(T.S("wiz.pair.site")));
            siteBox = new TextBox { Width = 420, Text = choice.Site, RightToLeft = RightToLeft.No };
            f.Controls.Add(siteBox);
            var check = new Button { Text = T.S("wiz.pair.check"), AutoSize = true };
            f.Controls.Add(check);
            pairInfo = Para(pair != null && !pair.Kept ? PairedText(pair) : "", pair != null ? Color.DarkGreen : (Color?)null, true);
            f.Controls.Add(pairInfo);
            check.Click += (s, e) => DoPair(check);
            next.Enabled = pair != null;
        }

        static string PairName(PairResult p)
        {
            return p.Kind == "supplier" ? (p.SupplierName ?? "") + " (" + p.PlantName + ")" : p.PlantName;
        }

        static string PairedText(PairResult p)
        {
            return p.Kind == "supplier" ? T.S("wiz.pair.okSupplier", p.SupplierName ?? "", p.PlantName) : T.S("wiz.pair.okPlant", p.PlantName, p.Profile);
        }

        void DoPair(Button check)
        {
            choice.Code = codeBox.Text;
            choice.Site = siteBox.Text.Trim();
            if (PairCode.Normalize(choice.Code) == null) { pairInfo.ForeColor = Color.Firebrick; pairInfo.Text = T.S("pair.format"); return; }
            check.Enabled = false;
            pairInfo.ForeColor = SystemColors.ControlText;
            pairInfo.Text = T.S("wiz.pair.checking");
            Background(() => SetupRun.Pair(choice), r =>
            {
                pair = r;
                var pre = RolePlan.PreTicked(r.Profile, r.Kind, facts);
                choice.Roles = choice.Roles.Count > 0 && choice.Roles.All(id => RolePlan.Unmet(Catalog.Role(id), r.Kind, facts).Count == 0) ? choice.Roles : pre;
                pairInfo.ForeColor = Color.DarkGreen;
                pairInfo.Text = PairedText(r);
                check.Enabled = true;
                next.Enabled = true;
            }, e =>
            {
                pairInfo.ForeColor = Color.Firebrick;
                pairInfo.Text = e is SiteException ? SetupRun.SiteProblem((SiteException)e, choice.Site) : T.S("wiz.pair.failed", e.Message);
                check.Enabled = true;
            });
        }

        void RolesPage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.roles.title");
            f.Controls.Add(Para(T.S("wiz.roles.body")));
            roleBoxes.Clear();
            ciToken = null;
            foreach (var role in Catalog.Roles)
            {
                if (!RolePlan.Shown(role, pair.Kind, pair.Profile)) continue;
                var unmet = RolePlan.Unmet(role, pair.Kind, facts);
                var box = new CheckBox { Text = Catalog.Pick(role.Name, T.Lang), AutoSize = true, Font = new Font(Font, FontStyle.Bold), Enabled = unmet.Count == 0, Checked = unmet.Count == 0 && choice.Roles.Contains(role.Id), Margin = new Padding(0, 10, 0, 0) };
                roleBoxes[role.Id] = box;
                f.Controls.Add(box);
                f.Controls.Add(Para(Catalog.Pick(role.Line, T.Lang)));
                f.Controls.Add(Para(Catalog.Pick(role.Needs, T.Lang), Color.DimGray));
                if (RolePlan.OffByProfile(pair.Profile, role.Id)) f.Controls.Add(Para(T.S(role.Id == CiRunner.Role ? "roles.offByProfileCi" : "roles.offByProfile"), Color.DarkGoldenrod));
                foreach (var why in unmet) f.Controls.Add(Para(T.S(why, Catalog.MainFreeGb), Color.Firebrick));
                box.CheckedChanged += (s, e) =>
                {
                    if (networkBox != null) networkBox.Enabled = TickedRoles().Any(id => Catalog.Role(id).Printing);
                    if (offlineBox != null) offlineBox.Enabled = OfflineOffered();
                    if (filesLiveBox != null) filesLiveBox.Enabled = OfflineOffered();
                    if (offlineCopyBox != null) offlineCopyBox.Enabled = OfflineOffered();
                    if (backupLiveBox != null) backupLiveBox.Enabled = backupToken.Enabled = OfflineOffered();
                    if (offlineCode != null) offlineCode.Enabled = offlineBox.Enabled && offlineBox.Checked;
                    if (ciToken != null) ciToken.Enabled = TickedRoles().Contains(CiRunner.Role);
                };
                // the CI runner (the owner 14.12): its registration token right under the role, from the repository's new-runner page
                if (role.Id == CiRunner.Role)
                {
                    f.Controls.Add(Para(T.S(CiRunner.Installed(SetupRun.CiRoot()) ? "wiz.roles.ciTokenKept" : "wiz.roles.ciToken", CiRunner.NewRunnerUrl), Color.DimGray));
                    ciToken = new TextBox { Width = 420, UseSystemPasswordChar = true, MaxLength = 100, RightToLeft = RightToLeft.No, Enabled = box.Checked };
                    f.Controls.Add(ciToken);
                }
            }
            networkBox = new CheckBox { Text = T.S("wiz.roles.network"), AutoSize = true, Checked = choice.NetworkPrinterSearch, Margin = new Padding(0, 14, 0, 0) };
            networkBox.Enabled = TickedRoles().Any(id => Catalog.Role(id).Printing);
            f.Controls.Add(networkBox);
            // stage 18: the offline page, only under the main server role of a plant computer, off unless ticked (spec §9)
            if (pair.Kind == "plant")
            {
                // 7A (the owner 13.12): the local copies for real, under the main server role
                filesLiveBox = new CheckBox { Text = T.S("wiz.roles.filesLive"), AutoSize = true, Checked = choice.FilesLive, Margin = new Padding(0, 14, 0, 0) };
                filesLiveBox.Enabled = OfflineOffered();
                f.Controls.Add(filesLiveBox);
                f.Controls.Add(Para(T.S("wiz.roles.filesLiveLine", Catalog.DataCapGb), Color.DimGray));
                offlineCopyBox = new CheckBox { Text = T.S("wiz.roles.offlineCopy"), AutoSize = true, Checked = choice.OfflineCopy, Margin = new Padding(0, 14, 0, 0) };
                offlineCopyBox.Enabled = OfflineOffered();
                f.Controls.Add(offlineCopyBox);
                f.Controls.Add(Para(T.S("wiz.roles.offlineCopyLine"), Color.DimGray));
                // stage 24 (plan item 9): the plant's local backup copy, with its read-only GitHub token (sealed, never shown again)
                backupLiveBox = new CheckBox { Text = T.S("wiz.roles.backupLive"), AutoSize = true, Checked = choice.BackupLive, Margin = new Padding(0, 14, 0, 0) };
                backupLiveBox.Enabled = OfflineOffered();
                f.Controls.Add(backupLiveBox);
                f.Controls.Add(Para(T.S("wiz.roles.backupLiveLine", BackupToken.KeepDays, BackupToken.StaleHours), Color.DimGray));
                f.Controls.Add(Para(T.S(BackupToken.Sealed(o) ? "wiz.roles.backupTokenKept" : "wiz.roles.backupToken", BackupToken.NewTokenUrl), Color.DimGray));
                backupToken = new TextBox { Width = 420, UseSystemPasswordChar = true, MaxLength = 255, RightToLeft = RightToLeft.No };
                backupToken.Enabled = OfflineOffered();
                f.Controls.Add(backupToken);
                offlineBox = new CheckBox { Text = T.S("wiz.roles.offline"), AutoSize = true, Checked = choice.OfflinePage, Margin = new Padding(0, 14, 0, 0) };
                offlineBox.Enabled = OfflineOffered();
                f.Controls.Add(offlineBox);
                f.Controls.Add(Para(T.S("wiz.roles.offlineCode"), Color.DimGray));
                offlineCode = new TextBox { Width = 200, UseSystemPasswordChar = true, MaxLength = 12, RightToLeft = RightToLeft.No };
                offlineCode.Enabled = offlineBox.Enabled && offlineBox.Checked;
                offlineBox.CheckedChanged += (s, e) => offlineCode.Enabled = offlineBox.Enabled && offlineBox.Checked;
                f.Controls.Add(offlineCode);
                // the time source (the owner 13.12): the plant's computers take their time from this one; off unless ticked
                timeBox = new CheckBox { Text = T.S("wiz.roles.time"), AutoSize = true, Checked = choice.TimeSource, Margin = new Padding(0, 14, 0, 0) };
                f.Controls.Add(timeBox);
                f.Controls.Add(Para(T.S("wiz.roles.timeLine"), Color.DimGray));
            }
            else
            {
                timeBox = filesLiveBox = offlineCopyBox = backupLiveBox = null;
                backupToken = null;
            }
            next.Enabled = true;
        }

        bool OfflineOffered()
        {
            return TickedRoles().Contains("main");
        }

        List<string> TickedRoles()
        {
            return roleBoxes.Where(kv => kv.Value.Checked).Select(kv => kv.Key).ToList();
        }

        void DataPage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.data.title");
            f.Controls.Add(Para(T.S("wiz.data.body", Catalog.DataCapGb)));
            if (string.IsNullOrEmpty(choice.DataDir)) choice.DataDir = DataFolder.Default(facts.Drives, o.DataDir);
            dataBox = new TextBox { Width = 460, Text = choice.DataDir, RightToLeft = RightToLeft.No };
            var browse = new Button { Text = T.S("wiz.data.browse"), AutoSize = true };
            browse.Click += (s, e) =>
            {
                using (var d = new FolderBrowserDialog { SelectedPath = dataBox.Text, ShowNewFolderButton = true })
                    if (d.ShowDialog(this) == DialogResult.OK) dataBox.Text = d.SelectedPath;
            };
            f.Controls.Add(dataBox);
            f.Controls.Add(browse);
            foreach (var d in facts.Drives.Where(x => x.Fixed))
                f.Controls.Add(Para(T.S("wiz.data.drive", d.Root, d.FreeBytes / MachineFacts.Gb) + (d.System ? " " + T.S("wiz.data.system") : "")));
            f.Controls.Add(Para(T.S("wiz.data.cap")));
            capBox = new NumericUpDown { Minimum = 1, Maximum = Catalog.DataCapGb, Value = Math.Min(Math.Max(choice.CapGb, 1), Catalog.DataCapGb), Width = 80 };
            f.Controls.Add(capBox);
            next.Enabled = true;
        }

        const int ApplyIndex = 6;

        /// <summary>
        /// "ייצוא נוכחות לעדכנית" (stage 23): the folder Adkanit reads adclock.dat from, the folder a person copies into by hand today,
        /// the mode, and for a folder on another computer the account that may write there. "בדיקה" checks them now, as far as this
        /// window can; the self-test after the apply checks them again as the service itself.
        /// </summary>
        void AdkanitPage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.adk.title");
            var a = choice.Adkanit ?? new AdkanitChoice();
            f.Controls.Add(Para(T.S("wiz.adk.body")));
            adkWatch = new RadioButton { Text = T.S("adkanit.mode.watch"), AutoSize = true, Checked = a.Mode == "watch" || !AdkanitFolders.Modes.Contains(a.Mode), Font = new Font(Font, FontStyle.Bold) };
            adkParity = new RadioButton { Text = T.S("adkanit.mode.parity"), AutoSize = true, Checked = a.Mode == "parity", Font = new Font(Font, FontStyle.Bold) };
            adkLive = new RadioButton { Text = T.S("adkanit.mode.live"), AutoSize = true, Checked = a.Mode == "live", Font = new Font(Font, FontStyle.Bold) };
            f.Controls.Add(adkWatch);
            f.Controls.Add(Para(T.S("wiz.adk.watchLine"), Color.DimGray));
            f.Controls.Add(adkParity);
            f.Controls.Add(Para(T.S("wiz.adk.parityLine"), Color.DimGray));
            f.Controls.Add(adkLive);
            f.Controls.Add(Para(T.S("wiz.adk.liveLine"), Color.DimGray));
            adkDrop = FolderRow(f, T.S("wiz.adk.drop"), a.DropDir);
            adkCompare = FolderRow(f, T.S("wiz.adk.compare"), a.CompareDir);
            f.Controls.Add(Para(T.S("wiz.adk.share"), Color.DimGray));
            f.Controls.Add(Para(T.S("wiz.adk.user")));
            adkUser = new TextBox { Width = 320, Text = a.ShareUser ?? "", RightToLeft = RightToLeft.No };
            f.Controls.Add(adkUser);
            f.Controls.Add(Para(T.S(AdkanitShare.Sealed(o) ? "wiz.adk.passwordKeep" : "wiz.adk.password")));
            adkPassword = new TextBox { Width = 320, UseSystemPasswordChar = true, RightToLeft = RightToLeft.No };
            f.Controls.Add(adkPassword);
            adkGrant = new CheckBox { Text = T.S("wiz.adk.grant"), AutoSize = true, Checked = a.GrantWrite || choice.Adkanit == null, Margin = new Padding(0, 12, 0, 0) };
            f.Controls.Add(adkGrant);
            var check = new Button { Text = T.S("wiz.adk.check"), AutoSize = true };
            f.Controls.Add(check);
            adkResult = Para("");
            f.Controls.Add(adkResult);
            EventHandler sync = (s, e) =>
            {
                var unc = AdkanitFolders.IsUnc(adkDrop.Text.Trim()) || AdkanitFolders.IsUnc(adkCompare.Text.Trim());
                adkUser.Enabled = adkPassword.Enabled = unc;
                adkGrant.Enabled = adkDrop.Text.Trim().Length > 0 && !AdkanitFolders.IsUnc(adkDrop.Text.Trim());
            };
            adkDrop.TextChanged += sync;
            adkCompare.TextChanged += sync;
            sync(null, EventArgs.Empty);
            check.Click += (s, e) => CheckAdkanit(check);
            next.Enabled = true;
        }

        TextBox FolderRow(FlowLayoutPanel f, string label, string value)
        {
            f.Controls.Add(Para(label));
            var box = new TextBox { Width = 460, Text = value ?? "", RightToLeft = RightToLeft.No };
            var pick = new Button { Text = T.S("wiz.data.browse"), AutoSize = true };
            pick.Click += (s, e) =>
            {
                using (var d = new FolderBrowserDialog { SelectedPath = box.Text, ShowNewFolderButton = false })
                    if (d.ShowDialog(this) == DialogResult.OK) box.Text = d.SelectedPath;
            };
            f.Controls.Add(box);
            f.Controls.Add(pick);
            return box;
        }

        /// <summary>the page's choice; the password goes into a SecureString and the box is emptied</summary>
        AdkanitChoice ReadAdkanitPage(bool clearPassword)
        {
            var c = new AdkanitChoice
            {
                Mode = adkLive.Checked ? "live" : adkParity.Checked ? "parity" : "watch",
                DropDir = adkDrop.Text.Trim().TrimEnd('\\'),
                CompareDir = adkCompare.Text.Trim().TrimEnd('\\'),
                ShareUser = adkUser.Enabled && adkUser.Text.Trim().Length > 0 ? adkUser.Text.Trim() : null,
                GrantWrite = adkGrant.Enabled && adkGrant.Checked,
            };
            if (adkPassword.Enabled && adkPassword.TextLength > 0)
            {
                var pw = new System.Security.SecureString();
                foreach (var ch in adkPassword.Text) pw.AppendChar(ch);
                pw.MakeReadOnly();
                c.SharePassword = pw;
            }
            if (clearPassword) adkPassword.Clear();
            return c;
        }

        /// <summary>"בדיקה": each folder there, the drop folder writable by the service (a local folder: its rules; a share: a real write
        /// with the account given, then the connection closed again)</summary>
        void CheckAdkanit(Button check)
        {
            var c = ReadAdkanitPage(false);
            var problems = AdkanitFolders.Check(c, AdkanitShare.Sealed(o));
            if (problems.Count > 0) { adkResult.ForeColor = Color.Firebrick; adkResult.Text = string.Join(Environment.NewLine, problems.Select(k => T.S(k))); return; }
            check.Enabled = false;
            adkResult.ForeColor = SystemColors.ControlText;
            adkResult.Text = T.S("wiz.adk.checking");
            Background(() =>
            {
                var lines = new List<string>();
                var share = AdkanitFolders.Share(c);
                var connected = false;
                try
                {
                    if (share != null && c.ShareUser != null)
                    {
                        try { connected = AdkanitShare.Connect(share, c.ShareUser, AdkanitShare.Plain(c.SharePassword)) == 0; }
                        catch (Exception e) { lines.Add(T.S("wiz.adk.shareBad", share, e.Message)); }
                    }
                    if (c.DropDir.Length > 0)
                    {
                        if (!System.IO.Directory.Exists(c.DropDir)) lines.Add(T.S("st.adkanit.dropMissing", c.DropDir));
                        else if (AdkanitFolders.IsUnc(c.DropDir))
                        {
                            var w = AdkanitShare.ProbeWrite(c.DropDir);
                            lines.Add(w == null ? T.S("wiz.adk.dropOk", c.DropDir) : T.S("st.adkanit.dropNoWrite", c.DropDir, w));
                        }
                        else
                        {
                            var can = AdkanitFolders.ServiceCanWrite(AdkanitFolders.ReadAces(c.DropDir), AdkanitFolders.ServiceSids(null));
                            lines.Add(can ? T.S("wiz.adk.dropOk", c.DropDir) : c.GrantWrite ? T.S("wiz.adk.willGrant", c.DropDir) : T.S("wiz.adk.noRight", c.DropDir));
                        }
                    }
                    if (c.CompareDir.Length > 0) lines.Add(System.IO.Directory.Exists(c.CompareDir) ? T.S("wiz.adk.compareOk", c.CompareDir) : T.S("st.adkanit.compareBad", c.CompareDir));
                }
                finally
                {
                    if (connected) AdkanitShare.Disconnect(share);
                }
                return lines;
            }, lines =>
            {
                adkResult.ForeColor = SystemColors.ControlText;
                adkResult.Text = string.Join(Environment.NewLine, lines);
                check.Enabled = true;
            }, e =>
            {
                adkResult.ForeColor = Color.Firebrick;
                adkResult.Text = e.Message;
                check.Enabled = true;
            });
        }

        /// <summary>
        /// "מחבר חשבשבת": which Windows account its service runs as (spec §2). the owner 7.12: the account that runs the Hashavshevet tasks
        /// today, so that is the default; or a new local account goldflow-erp with a password nobody is shown.
        /// </summary>
        void ErpPage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.erp.title");
            var c = choice.Erp ?? new Erp.ErpChoice();
            f.Controls.Add(Para(T.S("wiz.erp.body")));
            erpExisting = new RadioButton { Text = T.S("wiz.erp.existing"), AutoSize = true, Checked = c.Account != Erp.ErpChoice.New, Font = new Font(Font, FontStyle.Bold) };
            f.Controls.Add(erpExisting);
            f.Controls.Add(Para(T.S("wiz.erp.existingLine")));
            f.Controls.Add(Para(T.S("wiz.erp.user")));
            erpUser = new TextBox { Width = 320, Text = c.User ?? "", RightToLeft = RightToLeft.No };
            f.Controls.Add(erpUser);
            f.Controls.Add(Para(T.S("wiz.erp.password")));
            erpPassword = new TextBox { Width = 320, UseSystemPasswordChar = true, RightToLeft = RightToLeft.No };
            f.Controls.Add(erpPassword);
            erpNew = new RadioButton { Text = T.S("wiz.erp.new", Erp.ErpAccount.NewAccountName), AutoSize = true, Checked = c.Account == Erp.ErpChoice.New, Font = new Font(Font, FontStyle.Bold), Margin = new Padding(0, 14, 0, 0) };
            f.Controls.Add(erpNew);
            f.Controls.Add(Para(T.S("wiz.erp.newLine")));
            f.Controls.Add(Para(T.S("wiz.erp.iface")));
            erpIface = new TextBox { Width = 420, Text = c.InterfaceDir ?? Erp.ErpConfig.DefaultInterfaceDir, RightToLeft = RightToLeft.No };
            f.Controls.Add(erpIface);
            f.Controls.Add(Para(T.S("wiz.erp.readOnly"), Color.DimGray));
            EventHandler sync = (s, e) => { erpUser.Enabled = erpPassword.Enabled = erpExisting.Checked; };
            erpExisting.CheckedChanged += sync;
            sync(null, EventArgs.Empty);
            next.Enabled = true;
        }

        /// <summary>the page's choice; the password goes into a SecureString and the box is emptied</summary>
        Erp.ErpChoice ReadErpPage(bool clearPassword)
        {
            var c = new Erp.ErpChoice { Account = erpNew.Checked ? Erp.ErpChoice.New : Erp.ErpChoice.Existing, User = erpUser.Text.Trim(), InterfaceDir = erpIface.Text.Trim() };
            if (c.Account == Erp.ErpChoice.Existing && erpPassword.TextLength > 0)
            {
                var pw = new System.Security.SecureString();
                foreach (var ch in erpPassword.Text) pw.AppendChar(ch);
                pw.MakeReadOnly();
                c.Password = pw;
            }
            if (clearPassword) erpPassword.Clear();
            return c;
        }

        void ApplyPage(FlowLayoutPanel f)
        {
            title.Text = T.S("wiz.apply.title");
            qrPanel = null;
            resultBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Width = 690, Height = 330, Font = new Font(Font.FontFamily, 10f) };
            f.Controls.Add(resultBox);
            var again = new Button { Text = T.S("wiz.apply.again"), AutoSize = true };
            again.Click += (s, e) => RunSelfTest();
            f.Controls.Add(again);
            statusBox = new CheckBox { Text = T.S("wiz.apply.openStatus"), AutoSize = true, Checked = openStatus };
            statusBox.CheckedChanged += (s, e) => openStatus = statusBox.Checked;
            f.Controls.Add(statusBox);
            next.Enabled = false;
            if (applied) { RunSelfTest(); return; }
            busy = true;
            back.Enabled = false;
            Background(() =>
            {
                SetupRun.Apply(choice, pair, o, line => BeginInvoke((Action)(() => resultBox.AppendText(line + Environment.NewLine))));
                return true;
            }, ok => { applied = appliedOnce = true; RunSelfTest(); }, e =>
            {
                busy = false;
                resultBox.AppendText(SetupRun.ApplyFailed(e, o.LogDir) + Environment.NewLine);
                back.Enabled = true;
            });
        }

        void RunSelfTest()
        {
            resultBox.AppendText(T.S("wiz.apply.testing") + Environment.NewLine);
            busy = true;
            back.Enabled = false;
            Background(() => SelfTest.Run(o, SelfTestEnv.Windows(o)), lines =>
            {
                busy = false;
                back.Enabled = true;
                resultBox.Text = SelfTest.Format(lines).Replace("\n", Environment.NewLine);
                // the Hashavshevet service did not start (a password Windows refused at the start): the way back to its page, said
                if (SelfTest.ErpAccountRed(lines)) resultBox.AppendText(Environment.NewLine + T.S("wiz.apply.erpBack") + Environment.NewLine);
                // red on a blocking line keeps the setup on this page: "נסה שוב", never half-installed and silent (spec §6)
                next.Enabled = !SelfTest.BlockingRed(lines);
                // WhatsApp ticked: its code to scan shows here too, drawn on this computer (the owner 2.12)
                if (next.Enabled && QrView.Wanted(choice.Roles) && qrPanel == null)
                {
                    qrPanel = new QrPanel(o.PipeName, 320) { Dock = DockStyle.None, Width = 690 };
                    resultBox.Parent.Controls.Add(qrPanel);
                }
            }, e =>
            {
                busy = false;
                back.Enabled = true;
                resultBox.AppendText(T.S("wiz.apply.testFailed", e.Message) + Environment.NewLine);
            });
        }

        void Next()
        {
            if (page == 2)
            {
                choice.Roles = TickedRoles();
                choice.NetworkPrinterSearch = networkBox.Checked && networkBox.Enabled;
                choice.OfflinePage = offlineBox != null && offlineBox.Checked && offlineBox.Enabled;
                choice.OfflineCode = choice.OfflinePage && offlineCode != null ? offlineCode.Text.Trim() : null;
                choice.TimeSource = timeBox != null && timeBox.Checked;
                choice.FilesLive = filesLiveBox != null && filesLiveBox.Checked && filesLiveBox.Enabled;
                choice.OfflineCopy = offlineCopyBox != null && offlineCopyBox.Checked && offlineCopyBox.Enabled;
                choice.BackupLive = backupLiveBox != null && backupLiveBox.Checked && backupLiveBox.Enabled;
                if (backupToken != null && backupToken.Enabled && backupToken.TextLength > 0) choice.BackupToken = backupToken.Text.Trim();
                choice.CiToken = ciToken != null && ciToken.Enabled && ciToken.TextLength > 0 ? ciToken.Text.Trim() : null;
                var problems = RolePlan.Check(choice.Roles, pair.Kind, facts);
                var off = SetupRun.CheckOffline(choice, pair.Kind, OfflineAccess.Sealed(o));
                if (off != null) problems.Add(off);
                var bk = SetupRun.CheckBackup(choice, pair.Kind, BackupToken.Sealed(o));
                if (bk != null) problems.Add(bk);
                var ci = CiRunner.Check(CiRunner.On(choice.Roles, pair.Kind), choice.CiToken, CiRunner.Installed(SetupRun.CiRoot()));
                if (ci != null) problems.Add(ci);
                if (problems.Count > 0) { Say(string.Join(Environment.NewLine, problems.Select(Problem))); return; }
                Go(3, true);
                return;
            }
            if (page == 3)
            {
                choice.DataDir = dataBox.Text.Trim();
                choice.CapGb = (int)capBox.Value;
                var problems = SetupRun.Check(choice, pair.Kind, facts, o).Where(k => !k.StartsWith("erp.", StringComparison.Ordinal)).ToList();
                if (problems.Count > 0) { Say(string.Join(Environment.NewLine, problems.Select(Problem))); return; }
            }
            if (page == 4)
            {
                var a = ReadAdkanitPage(true);
                var bad = AdkanitFolders.Check(a, AdkanitShare.Sealed(o));
                if (bad.Count > 0) { Say(string.Join(Environment.NewLine, bad.Select(k => T.S(k)))); return; }
                choice.Adkanit = a;
            }
            if (page == 5)
            {
                choice.Erp = ReadErpPage(false);
                var bad = Erp.ErpAccount.Check(choice.Erp);
                // the name and the password against Windows now, not at the end (QA 14.12)
                if (bad == null) bad = Erp.ErpAccount.CheckOnMachine(choice.Erp, Erp.ErpWindowsAccount.Exists, Erp.ErpWindowsAccount.TryLogon);
                if (bad != null)
                {
                    // the password box keeps what was typed: the person fixes the name or the password and presses "Next" again
                    Say(T.S(bad, Erp.ErpAccount.Normalize(choice.Erp.User)));
                    return;
                }
                erpPassword.Clear();
            }
            if (page == ApplyIndex) { DialogResult = DialogResult.OK; Close(); return; }
            Go(page + 1, true);
        }

        /// <summary>A refusal of the page, right to left in Hebrew (a plain MessageBox put the Hebrew lines left to right)</summary>
        void Say(string text)
        {
            var opts = T.Rtl ? MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign : 0;
            MessageBox.Show(this, text, T.S("app.name"), MessageBoxButtons.OK, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button1, opts);
        }

        static string Problem(string key)
        {
            var i = key.IndexOf(':');
            if (i < 0) return T.S(key, Catalog.MainFreeGb);
            var role = Catalog.Role(key.Substring(i + 1));
            return (role != null ? Catalog.Pick(role.Name, T.Lang) + ": " : "") + T.S(key.Substring(0, i), Catalog.MainFreeGb);
        }

        /// <summary>to page p, passing over the pages the ticked roles do not need (data folder, Hashavshevet account)</summary>
        void Go(int p, bool forward)
        {
            Func<int, bool> needed = x => x == 3 ? RolePlan.KeepsData(choice.Roles) : x == 4 ? pair != null && SetupRun.AdkanitOn(choice, pair.Kind) : x == 5 ? choice.Roles.Contains("erp") : true;
            while (p > 0 && p < ApplyIndex && !needed(p)) p += forward ? 1 : -1;
            Show(Math.Max(0, Math.Min(ApplyIndex, p)));
        }

        void Background<TR>(Func<TR> work, Action<TR> done, Action<Exception> failed)
        {
            new Thread(() =>
            {
                try
                {
                    var r = work();
                    BeginInvoke((Action)(() => done(r)));
                }
                catch (Exception e)
                {
                    BeginInvoke((Action)(() => failed(e)));
                }
            }) { IsBackground = true }.Start();
        }
    }

    /// <summary>The computer's printers and drives, for the roles' requirements and the data folder page.</summary>
    public static class Machine
    {
        public static MachineFacts Read()
        {
            var f = new MachineFacts();
            // Hashavshevet, for the roles page's "מחבר חשבשבת" (read only: registry, services, the main program's date)
            try { f.Erp = Erp.ErpProbe.Read(new Erp.WindowsErpSource()); }
            catch (Exception) { f.Erp = null; }
            f.Ci = CiRunner.Read();
            try { f.Printers = System.Drawing.Printing.PrinterSettings.InstalledPrinters.Count; }
            catch (Exception) { f.Printers = 0; }
            var sys = Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
            foreach (var d in DriveInfo.GetDrives())
            {
                try
                {
                    if (!d.IsReady) continue;
                    f.Drives.Add(new DriveFact { Root = d.RootDirectory.FullName, Fixed = d.DriveType == DriveType.Fixed, System = string.Equals(d.RootDirectory.FullName, sys, StringComparison.OrdinalIgnoreCase), FreeBytes = d.AvailableFreeSpace });
                }
                catch (Exception) { }
            }
            return f;
        }
    }
}
