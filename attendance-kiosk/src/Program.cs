// GOLD FLOW attendance kiosk: a small always-on-top QR in the corner of an old Windows XP screen. Workers scan it with their own phone to
// clock in or out. Offline: it only reads kiosk.txt next to the exe and the clock of the computer. .NET Framework 2.0, C# 2.0 syntax.
using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GoldFlowKiosk
{
    public static class Program
    {
        public const string Version = "0.2.0";

        // Vista and later scale a window that is not DPI aware (blurry QR at 125-200%). XP has no such entry point.
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private static void MakeDpiAware()
        {
            if (Environment.OSVersion.Version.Major < 6) return;
            try { SetProcessDPIAware(); }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
        }

        [STAThread]
        public static void Main()
        {
            MakeDpiAware(); // before any window exists
            bool created;
            Mutex mutex = new Mutex(true, "GoldFlowKiosk_single_instance", out created);
            if (!created) return; // already running on this computer
            Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { /* never show an error box on the entrance screen */ };
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e) { };
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new KioskForm());
            GC.KeepAlive(mutex);
        }
    }

    public class KioskForm : Form
    {
        private const int WS_EX_TOOLWINDOW = 0x00000080;
        private const int WS_EX_NOACTIVATE = 0x08000000;
        private const int WM_MOUSEACTIVATE = 0x0021;
        private const int MA_NOACTIVATE = 3;
        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

        private const int CaptionHeight96 = 40; // at 96 dpi; the caption area grows with the screen's dpi
        private const int QuietModules = 3;

        private int captionHeight = CaptionHeight96;
        private float dpiScale = 1f;
        private string baseDir;
        private KioskConfig config;
        private bool[,] matrix;
        private long shownStep = -1;
        private System.Windows.Forms.Timer tick;
        private System.Windows.Forms.Timer topTimer;
        private bool dragging;
        private Point dragStart;
        private ContextMenuStrip menu;

        public KioskForm()
        {
            baseDir = AppDomain.CurrentDomain.BaseDirectory;
            AutoScaleMode = AutoScaleMode.None; // the size is physical pixels (the process is DPI aware), never scaled again
            using (Graphics sg = Graphics.FromHwnd(IntPtr.Zero))
            {
                if (sg.DpiY >= 96f) dpiScale = sg.DpiY / 96f;
            }
            captionHeight = (int)Math.Round(CaptionHeight96 * dpiScale);
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.White;
            Text = "GOLD FLOW kiosk";
            Cursor = Cursors.SizeAll;

            menu = new ContextMenuStrip();
            menu.Items.Add("About / \u05D0\u05D5\u05D3\u05D5\u05EA", null, delegate(object s, EventArgs e) { ShowAbout(); });
            menu.Items.Add("Exit / \u05D9\u05E6\u05D9\u05D0\u05D4", null, delegate(object s, EventArgs e) { ConfirmExit(); });
            ContextMenuStrip = menu;

            Reload(true);
            ApplyPosition();

            tick = new System.Windows.Forms.Timer();
            tick.Interval = 1000;
            tick.Tick += delegate(object s, EventArgs e) { Safe(OnTick); };
            tick.Start();

            topTimer = new System.Windows.Forms.Timer();
            topTimer.Interval = 5000;
            topTimer.Tick += delegate(object s, EventArgs e) { Safe(KeepOnScreenAndTop); };
            topTimer.Start();

            // sleep / screen saver / display change: show again, in the corner it was, on top
            SystemEvents.PowerModeChanged += delegate(object s, PowerModeChangedEventArgs e) { if (e.Mode == PowerModes.Resume) Safe(Refresh2); };
            SystemEvents.DisplaySettingsChanged += delegate(object s, EventArgs e) { Safe(delegate() { ApplyPosition(); Refresh2(); }); };
            SystemEvents.SessionSwitch += delegate(object s, SessionSwitchEventArgs e) { Safe(Refresh2); };
        }

        private delegate void Action0();

        private static void Safe(Action0 a)
        {
            try { a(); } catch (Exception) { }
        }

        private void Refresh2()
        {
            shownStep = -1;
            OnTick();
            AssertTop();
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_MOUSEACTIVATE)
            {
                m.Result = (IntPtr)MA_NOACTIVATE;
                return;
            }
            base.WndProc(ref m);
        }

        // the square must stay inside the working area (not under the taskbar, on any edge) of some screen: a monitor unplugged,
        // a resolution change, a taskbar moved. If it is not, it goes back to its saved or default corner.
        private void KeepOnScreenAndTop()
        {
            if (!dragging && !OnSomeScreen(new Rectangle(Left, Top, Width, Height))) ApplyPosition();
            AssertTop();
        }

        private void AssertTop()
        {
            if (!IsHandleCreated) return;
            if (!Visible) Visible = true;
            TopMost = true;
            SetWindowPos(Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }

        // ---- config and code ----
        private void Reload(bool force)
        {
            string path = Path.Combine(baseDir, "kiosk.txt");
            string text = null;
            try { if (File.Exists(path)) text = File.ReadAllText(path); } catch (Exception) { }
            KioskConfig c = KioskConfig.Parse(text);
            config = c;
            int size = c.Size;
            if (ClientSize.Width != size || ClientSize.Height != size) ClientSize = new Size(size, size);
            RebuildMatrix(KioskCode.UnixNow());
            Invalidate();
        }

        private void RebuildMatrix(long unix)
        {
            matrix = null;
            shownStep = KioskCode.StepOf(unix);
            if (config != null && config.Ok)
            {
                try { matrix = QrEncoder.Encode(KioskCode.QrText(config, unix)); }
                catch (Exception) { matrix = null; }
            }
        }

        private void OnTick()
        {
            long unix = KioskCode.UnixNow();
            if (KioskCode.StepOf(unix) != shownStep) Reload(false); // re-reads kiosk.txt too: a fixed file is picked up without a restart
            else Invalidate();                                     // the clock
        }

        // ---- position ----
        private string PosPath { get { return Path.Combine(baseDir, "kiosk-pos.txt"); } }

        private void ApplyPosition()
        {
            Point p = DefaultPosition();
            try
            {
                if (File.Exists(PosPath))
                {
                    int x = int.MinValue, y = int.MinValue;
                    string[] lines = File.ReadAllText(PosPath).Replace("\r", "").Split('\n');
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string l = lines[i].Trim();
                        int eq = l.IndexOf('=');
                        if (eq <= 0) continue;
                        int v;
                        if (!int.TryParse(l.Substring(eq + 1).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out v)) continue;
                        string k = l.Substring(0, eq).Trim().ToLowerInvariant();
                        if (k == "x") x = v; else if (k == "y") y = v;
                    }
                    if (x != int.MinValue && y != int.MinValue && OnSomeScreen(new Rectangle(x, y, Width, Height))) p = new Point(x, y);
                }
            }
            catch (Exception) { }
            Location = p;
        }

        private Point DefaultPosition()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea; // excludes the taskbar, wherever it is docked
            return new Point(wa.Left + 8, wa.Bottom - Height - 8);
        }

        private static bool OnSomeScreen(Rectangle r)
        {
            Screen[] all = Screen.AllScreens;
            for (int i = 0; i < all.Length; i++)
            {
                Rectangle i2 = Rectangle.Intersect(all[i].WorkingArea, r);
                if (i2.Width >= r.Width / 2 && i2.Height >= r.Height / 2) return true;
            }
            return false;
        }

        private void SavePosition()
        {
            try { File.WriteAllText(PosPath, "x=" + Left.ToString(CultureInfo.InvariantCulture) + "\r\ny=" + Top.ToString(CultureInfo.InvariantCulture) + "\r\n"); }
            catch (Exception) { }
        }

        // ---- dragging ----
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) { dragging = true; dragStart = e.Location; }
            base.OnMouseDown(e);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (dragging) Location = new Point(Left + e.X - dragStart.X, Top + e.Y - dragStart.Y);
            base.OnMouseMove(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (dragging) { dragging = false; SavePosition(); }
            base.OnMouseUp(e);
        }

        // ---- menu ----
        private void ShowAbout()
        {
            string plant = config != null ? config.Plant : "";
            string id = config != null ? config.Id : "";
            MessageBox.Show(
                "GOLD FLOW attendance kiosk " + Program.Version + "\r\n" + (plant.Length > 0 ? plant + "\r\n" : "") + (id.Length > 0 ? "id: " + id + "\r\n" : "") +
                "\r\nA new code every 15 seconds. Offline: it uses only this computer's clock.\r\nThe clock of this computer must be right.",
                "GOLD FLOW", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void ConfirmExit()
        {
            DialogResult r = MessageBox.Show("Close the attendance QR? Workers will not be able to clock in until it is started again.\r\n\u05DC\u05E1\u05D2\u05D5\u05E8 \u05D0\u05EA \u05D4\u05BEQR \u05E9\u05DC \u05D4\u05D4\u05D7\u05EA\u05DE\u05D4? \u05E2\u05D3 \u05E9\u05D9\u05D5\u05E4\u05E2\u05DC \u05E9\u05D5\u05D1 \u05D0\u05D9 \u05D0\u05E4\u05E9\u05E8 \u05DC\u05D4\u05D7\u05EA\u05D9\u05DD.",
                "GOLD FLOW", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (r == DialogResult.Yes) Application.Exit();
        }

        // ---- painting ----
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(Color.White);
            int w = ClientSize.Width, h = ClientSize.Height;
            int qrArea = h - captionHeight;
            if (matrix != null)
            {
                int n = matrix.GetLength(0);
                int px = Math.Max(1, Math.Min(w, qrArea) / (n + 2 * QuietModules));
                int total = px * n;
                int ox = (w - total) / 2, oy = (qrArea - total) / 2;
                using (SolidBrush dark = new SolidBrush(Color.Black))
                {
                    for (int y = 0; y < n; y++)
                        for (int x = 0; x < n; x++)
                            if (matrix[y, x]) g.FillRectangle(dark, ox + x * px, oy + y * px, px, px);
                }
            }
            else
            {
                string msg = "kiosk.txt\r\n" + (config != null && config.Error.Length > 0 ? config.Error : "?") + "\r\n\u05D7\u05E1\u05E8 \u05D0\u05D5 \u05E9\u05D2\u05D5\u05D9 / missing or bad";
                using (Font f = new Font("Tahoma", 9f, FontStyle.Bold))
                using (SolidBrush red = new SolidBrush(Color.Red))
                {
                    StringFormat sf = new StringFormat();
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Center;
                    g.DrawString(msg, f, red, new RectangleF(4, 4, w - 8, qrArea - 8), sf);
                }
            }
            DrawCaption(g, w, h);
            using (Pen p = new Pen(Color.FromArgb(120, 120, 120))) g.DrawRectangle(p, 0, 0, w - 1, h - 1);
        }

        private int S(int px96)
        {
            return (int)Math.Round(px96 * dpiScale);
        }

        private void DrawCaption(Graphics g, int w, int h)
        {
            string clock = DateTime.Now.ToString("HH:mm", CultureInfo.InvariantCulture);
            string caption = "\u05E1\u05E8\u05E7\u05D5 \u05DC\u05D4\u05D7\u05EA\u05DE\u05D4 \u00B7 Scan to clock in";
            StringFormat sf = new StringFormat();
            sf.Alignment = StringAlignment.Center;
            sf.LineAlignment = StringAlignment.Center;
            sf.FormatFlags = StringFormatFlags.NoWrap;
            using (SolidBrush ink = new SolidBrush(Color.Black))
            {
                using (Font f = new Font("Tahoma", 8f, FontStyle.Bold))
                    g.DrawString(clock, f, ink, new RectangleF(0, h - captionHeight + S(2), w, S(16)), sf);
                float size = 8f;
                Font cf = new Font("Tahoma", size, FontStyle.Regular);
                while (size > 5f && g.MeasureString(caption, cf).Width > w - 6)
                {
                    cf.Dispose();
                    size -= 0.5f;
                    cf = new Font("Tahoma", size, FontStyle.Regular);
                }
                g.DrawString(caption, cf, ink, new RectangleF(0, h - captionHeight + S(18), w, S(20)), sf);
                cf.Dispose();
            }
        }
    }
}
