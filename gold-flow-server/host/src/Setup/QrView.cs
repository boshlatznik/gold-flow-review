using System;
using System.Collections.Generic;
using System.Linq;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The code to scan as the status window and the setup's last page draw it (the owner 2.12): the squares come from the core (app/src/qr.mjs)
    /// over the local pipe's "qr" verb, so the code shows even when the site cannot be reached. Nothing here logs or keeps it.
    /// </summary>
    public static class QrView
    {
        /// <summary>the module's rows from the pipe's answer, or null when it shows no code</summary>
        public static string[] Rows(string qrJson, string module)
        {
            try
            {
                var m = Json.Obj(Json.Obj(Json.ParseObject(qrJson), "modules"), module);
                var rows = Json.Strings(m, "rows");
                if (rows.Count == 0 || rows.Any(r => r.Length != rows.Count || r.Any(c => c != '0' && c != '1'))) return null;
                return rows.ToArray();
            }
            catch (FormatException) { return null; }
        }

        /// <summary>The size of a square in pixels so the code, with its 4-square quiet zone, fits in px (at least 3 per square).</summary>
        public static int Scale(int squares, int px)
        {
            return Math.Max(3, px / (squares + 8));
        }

        /// <summary>dark[y, x] for the drawn image, quiet zone included (a scanner needs the white border)</summary>
        public static bool[,] Pixels(string[] rows, int scale, int quiet = 4)
        {
            var n = rows.Length;
            var size = (n + 2 * quiet) * scale;
            var px = new bool[size, size];
            for (var y = 0; y < n; y++)
                for (var x = 0; x < n; x++)
                    if (rows[y][x] == '1')
                        for (var dy = 0; dy < scale; dy++)
                            for (var dx = 0; dx < scale; dx++)
                                px[(y + quiet) * scale + dy, (x + quiet) * scale + dx] = true;
            return px;
        }

        /// <summary>the setup ticked the WhatsApp role, so its last page waits for the code</summary>
        public static bool Wanted(IEnumerable<string> roles)
        {
            return roles.Contains("whatsapp");
        }
    }
}
