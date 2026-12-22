using System;
using System.Drawing;
using System.Windows.Forms;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Ui
{
    /// <summary>
    /// The WhatsApp code to scan, big: "סרוק עם WhatsApp בטלפון → מכשירים מקושרים". It asks the service over the local pipe every two
    /// seconds, so it follows the code when WhatsApp replaces it (about every 20 s) and hides itself once the phone is linked.
    /// </summary>
    public sealed class QrPanel : Panel
    {
        readonly string pipe;
        readonly Label text = new Label { Dock = DockStyle.Top, Height = 54, TextAlign = ContentAlignment.MiddleCenter };
        readonly PictureBox picture = new PictureBox { Dock = DockStyle.Fill, SizeMode = PictureBoxSizeMode.CenterImage, BackColor = Color.White };
        readonly Timer timer = new Timer { Interval = 2000 };
        string shown;

        public QrPanel(string pipe, int height = 380)
        {
            this.pipe = pipe;
            Height = height;
            Dock = DockStyle.Top;
            BackColor = Color.White;
            Padding = new Padding(8);
            Visible = false;
            text.Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 12f, FontStyle.Bold);
            text.Text = T.S("qr.scan");
            Controls.Add(picture);
            Controls.Add(text);
            timer.Tick += (s, e) => Poll();
            timer.Start();
            Poll();
        }

        void Poll()
        {
            string answer = null;
            try { answer = StatusPipe.Query(pipe, "qr", 1000); }
            catch (Exception) { }
            var rows = answer != null ? QrView.Rows(answer, "whatsapp") : null;
            var key = rows != null ? string.Join("", rows) : null;
            if (key == shown) return;
            shown = key;
            Visible = rows != null;
            var old = picture.Image;
            picture.Image = rows != null ? Draw(rows, Height - text.Height - 20) : null;
            if (old != null) old.Dispose();
        }

        static Bitmap Draw(string[] rows, int px)
        {
            var scale = QrView.Scale(rows.Length, px);
            var dark = QrView.Pixels(rows, scale);
            var n = dark.GetLength(0);
            var bmp = new Bitmap(n, n);
            using (var g = Graphics.FromImage(bmp)) g.Clear(Color.White);
            for (var y = 0; y < n; y++)
                for (var x = 0; x < n; x++)
                    if (dark[y, x]) bmp.SetPixel(x, y, Color.Black);
            return bmp;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer.Dispose();
                if (picture.Image != null) picture.Image.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>The GOLD FLOW "GF" logo (public/favicon.svg, drawn into src/app.ico) for every window and the tray.</summary>
    public static class AppIcon
    {
        static Icon icon;

        public static Icon Get()
        {
            if (icon != null) return icon;
            try
            {
                using (var s = typeof(AppIcon).Assembly.GetManifestResourceStream("app.ico"))
                    icon = s != null ? new Icon(s) : SystemIcons.Application;
            }
            catch (Exception) { icon = SystemIcons.Application; }
            return icon;
        }
    }
}
