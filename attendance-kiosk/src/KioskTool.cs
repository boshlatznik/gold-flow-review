// Test helper (not shipped): prints what the kiosk computes, so the Node tests can check it against the golden vectors and decode the QR.
//   KioskTool.exe vector <secret-base64url> <unix>      -> "<step> <code>"
//   KioskTool.exe qr <kiosk.txt path> <unix>            -> the QR text, then the matrix as rows of 0/1
//   KioskTool.exe text <string>                         -> the matrix of any text
//   KioskTool.exe config <kiosk.txt path>               -> "ok id=.. size=.." or "error: ..."
using System;
using System.IO;
using System.Text;

namespace GoldFlowKiosk
{
    public static class KioskTool
    {
        public static int Main(string[] args)
        {
            if (args.Length >= 3 && args[0] == "vector")
            {
                long unix = long.Parse(args[2]);
                long step = KioskCode.StepOf(unix);
                Console.WriteLine(step + " " + KioskCode.Code(KioskCode.Base64UrlDecode(args[1]), step));
                return 0;
            }
            if (args.Length >= 3 && args[0] == "qr")
            {
                KioskConfig cfg = KioskConfig.Parse(File.ReadAllText(args[1]));
                if (!cfg.Ok) { Console.WriteLine("error: " + cfg.Error); return 1; }
                string text = KioskCode.QrText(cfg, long.Parse(args[2]));
                Console.WriteLine(text);
                bool[,] m = QrEncoder.Encode(text);
                for (int y = 0; y < m.GetLength(0); y++)
                {
                    StringBuilder sb = new StringBuilder();
                    for (int x = 0; x < m.GetLength(1); x++) sb.Append(m[y, x] ? '1' : '0');
                    Console.WriteLine(sb.ToString());
                }
                return 0;
            }
            if (args.Length >= 2 && args[0] == "text")
            {
                bool[,] m = QrEncoder.Encode(args[1]);
                for (int y = 0; y < m.GetLength(0); y++)
                {
                    StringBuilder sb = new StringBuilder();
                    for (int x = 0; x < m.GetLength(1); x++) sb.Append(m[y, x] ? '1' : '0');
                    Console.WriteLine(sb.ToString());
                }
                return 0;
            }
            if (args.Length >= 2 && args[0] == "config")
            {
                string text = File.Exists(args[1]) ? File.ReadAllText(args[1]) : null;
                KioskConfig cfg = KioskConfig.Parse(text);
                Console.WriteLine(cfg.Ok ? "ok id=" + cfg.Id + " size=" + cfg.Size + " plant=" + cfg.Plant : "error: " + cfg.Error);
                return cfg.Ok ? 0 : 1;
            }
            Console.WriteLine("usage: vector|qr|config");
            return 2;
        }
    }
}
