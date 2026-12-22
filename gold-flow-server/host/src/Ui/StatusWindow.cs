using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Ui
{
    /// <summary>
    /// The status window (docs/specs/gold-flow-server.md §6): paired plant or supplier, roles, version, the service and each module, the
    /// data folder, the last 200 log lines, and the buttons "בדיקה עצמית", "פתח תיקיית יומנים", "שינוי תפקידים" and "הסרה". It reads the
    /// service over the local status pipe: there is no HTTP port, not even on localhost. Every state is shown here even when the site
    /// cannot be reached (lesson §11).
    /// </summary>
    public sealed class StatusWindow : Form
    {
        readonly HostOptions o;
        readonly Label summary = new Label { Dock = DockStyle.Top, AutoSize = false, Height = 120, Padding = new Padding(12) };
        readonly TextBox details = new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, WordWrap = false };
        readonly FlowLayoutPanel buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(8) };
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 5000 };
        public bool ChangeRoles;
        readonly NotifyIcon tray = new NotifyIcon();
        bool exiting;

        public StatusWindow(HostOptions o)
        {
            this.o = o;
            var saved = SetupRun.Saved(o);
            T.Lang = T.NormalizeLang(saved != null ? Json.Str(saved, "lang") : null) ?? T.FromWindows();
            Text = T.S("app.name") + " – " + T.S("status.title");
            RightToLeft = T.Rtl ? RightToLeft.Yes : RightToLeft.No;
            RightToLeftLayout = T.Rtl;
            Width = 820;
            Height = 620;
            Font = SystemFonts.MessageBoxFont;
            StartPosition = FormStartPosition.CenterScreen;
            Icon = AppIcon.Get();
            details.Font = new Font(FontFamily.GenericMonospace, 9f);
            details.RightToLeft = RightToLeft.No;
            Controls.Add(details);
            // the WhatsApp code to scan, big, at the top while WhatsApp waits for a phone; gone once linked (the owner 2.12)
            Controls.Add(new QrPanel(o.PipeName));
            Controls.Add(summary);
            Controls.Add(buttons);
            // the tray icon: the GF logo, the window and the self-test one click away; closing the window keeps the icon
            tray.Icon = AppIcon.Get();
            tray.Text = T.S("app.name");
            tray.Visible = true;
            var menu = new ContextMenuStrip { RightToLeft = T.Rtl ? RightToLeft.Yes : RightToLeft.No };
            menu.Items.Add(T.S("tray.open"), null, (s, e) => ShowWindow());
            menu.Items.Add(T.S("status.selftest"), null, (s, e) => { ShowWindow(); RunSelfTest(); });
            menu.Items.Add(T.S("status.logs"), null, (s, e) => { Directory.CreateDirectory(o.LogDir); Process.Start("explorer.exe", "\"" + o.LogDir + "\""); });
            menu.Items.Add(T.S("status.roles"), null, (s, e) => { ChangeRoles = true; exiting = true; Close(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(T.S("tray.exit"), null, (s, e) => { exiting = true; Close(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => ShowWindow();
            buttons.FlowDirection = T.Rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight;
            Add("status.selftest", (s, e) => RunSelfTest());
            Add("status.logs", (s, e) => { Directory.CreateDirectory(o.LogDir); Process.Start("explorer.exe", "\"" + o.LogDir + "\""); });
            Add("status.roles", (s, e) => { ChangeRoles = true; exiting = true; Close(); });
            Add("status.uninstall", (s, e) => Uninstall());
            timer.Tick += (s, e) => Refresh2();
            timer.Start();
            Refresh2();
        }

        void ShowWindow()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        /// <summary>The window's X hides it to the tray; "סגור את הסמל" and "שינוי תפקידים" really close.</summary>
        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!exiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            tray.Visible = false;
            tray.Dispose();
            base.OnFormClosing(e);
        }

        void Add(string key, EventHandler click)
        {
            var b = new Button { Text = T.S(key), AutoSize = true };
            b.Click += click;
            buttons.Controls.Add(b);
        }

        void Refresh2()
        {
            var saved = SetupRun.Saved(o);
            var server = SetupRun.SavedServer(o);
            var b = new StringBuilder();
            if (server == null) b.AppendLine(T.S("status.notPaired"));
            else
            {
                var name = Json.Str(server, "supplierName") ?? Json.Str(server, "plantName");
                b.AppendLine(T.S("status.paired", name, Json.Str(server, "site")));
            }
            if (saved != null)
            {
                var roles = Json.Strings(saved, "roles").Select(id => { var r = Catalog.Role(id); return r != null ? Catalog.Pick(r.Name, T.Lang) : id; });
                b.AppendLine(T.S("status.roles.line", string.Join(", ", roles)));
                var data = Json.Str(saved, "dataDir");
                if (data != null) b.AppendLine(T.S("status.data", data));
            }
            string state = null;
            try { state = StatusPipe.Query(o.PipeName, "state", 1500); }
            catch (Exception) { }
            // the version that runs is the release the service took (the owner 13.12: 0.17.0 ran while the window said 0.13.0, the installed host)
            var running = RunningRelease(state);
            b.AppendLine(running != null && running != HostRuntime.Version ? T.S("status.versionHost", running, HostRuntime.Version) : T.S("status.version", HostRuntime.Version));
            b.AppendLine(state != null ? T.S("status.service.ok") : T.S("status.service.none"));
            summary.Text = b.ToString();
            summary.ForeColor = state != null ? SystemColors.ControlText : Color.Firebrick;
            details.Text = (state != null ? Modules(state) : "") + LogTail(200);
        }

        /// <summary>The release the service runs, from its state line ("…;release=0.17.0/good;…"); null when the service didn't answer.</summary>
        public static string RunningRelease(string state)
        {
            if (state == null) return null;
            var m = System.Text.RegularExpressions.Regex.Match(state, @"(?:^|;)release=(\d+\.\d+\.\d+)(?:/|;|$)");
            return m.Success ? m.Groups[1].Value : null;
        }

        static string Modules(string state)
        {
            try
            {
                var core = Json.Obj(Json.ParseObject(state), "core");
                var mods = Json.Obj(core, "modules");
                if (mods == null || mods.Count == 0) return "";
                var b = new StringBuilder();
                foreach (var kv in mods)
                {
                    var m = kv.Value as System.Collections.Generic.Dictionary<string, object>;
                    b.Append(kv.Key).Append(": ").AppendLine(m != null ? (Json.Str(m, "state") ?? Json.Str(m, "status") ?? "?") : "?");
                }
                // the Hashavshevet module runs in its own service (GoldFlowErp); the main service passes on what that one answers
                var root = Json.ParseObject(state);
                if (root.ContainsKey("erp") && root["erp"] != null)
                    b.Append("erp-hashavshevet: ").AppendLine(Erp.ErpRuntime.ModuleState(Json.Obj(root, "erp").ContainsKey("core") ? Json.Write(root["erp"]) : null));
                return b.AppendLine().ToString();
            }
            catch (Exception) { return ""; }
        }

        string LogTail(int n)
        {
            try
            {
                if (!Directory.Exists(o.LogDir)) return "";
                var newest = new DirectoryInfo(o.LogDir).GetFiles("*.log").OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
                if (newest == null) return "";
                using (var s = new FileStream(newest.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var r = new StreamReader(s, ConfigFile.Utf8NoBom))
                {
                    var lines = r.ReadToEnd().Split('\n');
                    return newest.Name + Environment.NewLine + string.Join(Environment.NewLine, lines.Skip(Math.Max(0, lines.Length - n)));
                }
            }
            catch (Exception e) { return e.Message; }
        }

        void RunSelfTest()
        {
            details.Text = T.S("wiz.apply.testing");
            new Thread(() =>
            {
                string text;
                try { text = SelfTest.Format(SelfTest.Run(o, SelfTestEnv.Windows(o))).Replace("\n", Environment.NewLine); }
                catch (Exception e) { text = e.Message; }
                BeginInvoke((Action)(() => { timer.Stop(); details.Text = text; }));
            }) { IsBackground = true }.Start();
        }

        /// <summary>
        /// Uninstalling is Windows' own (Settings → Apps, or the Store): it removes the package and its service. The data folder, the
        /// config and the logs stay, and the computer stays on the site's list until it is disconnected there ("נתק שרת").
        /// </summary>
        void Uninstall()
        {
            // the classic install (Windows Server 2019, installer/classic): there is no entry in Settings → Apps; its own uninstall.ps1
            // removes it (QA 14.12: the window sent a Server 2019 to an Apps page where GOLD FLOW Server is not listed)
            var script = SetupRun.ClassicUninstall(o.ProgramDir);
            var text = script != null ? T.S("status.uninstall.classic", o.DataDir, script) : T.S("status.uninstall.body", o.DataDir);
            var opts = T.Rtl ? MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign : 0;
            if (MessageBox.Show(this, text, T.S("app.name"), MessageBoxButtons.OKCancel, MessageBoxIcon.Information, MessageBoxDefaultButton.Button2, opts) != DialogResult.OK) return;
            if (script == null) { Process.Start(new ProcessStartInfo("ms-settings:appsfeatures") { UseShellExecute = true }); return; }
            // the program never starts PowerShell itself (setup-catalog.test.mjs): the line goes to the clipboard, the person pastes it
            Clipboard.SetText(SetupRun.ClassicUninstallLine(script));
        }


    }
}
