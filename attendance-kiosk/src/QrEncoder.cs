// QR Code encoder for GOLD FLOW attendance kiosk: byte mode, error correction M, versions 1-10 (up to 213 bytes), automatic mask.
// No external libraries. C# 2.0 syntax only (the XP computers run .NET Framework 2.0). The JavaScript port in kiosk.html is
// line-for-line the same algorithm, and the tests require both to produce the identical matrix.
using System;
using System.Text;

namespace GoldFlowKiosk
{
    public static class QrEncoder
    {
        // ECC level M, per version 1..10: codewords of error correction per block, then groups (count1, data1, count2, data2)
        private static readonly int[][] Blocks = new int[][]
        {
            new int[] { 10, 1, 16, 0, 0 },
            new int[] { 16, 1, 28, 0, 0 },
            new int[] { 26, 1, 44, 0, 0 },
            new int[] { 18, 2, 32, 0, 0 },
            new int[] { 24, 2, 43, 0, 0 },
            new int[] { 16, 4, 27, 0, 0 },
            new int[] { 18, 4, 31, 0, 0 },
            new int[] { 22, 2, 38, 2, 39 },
            new int[] { 22, 3, 36, 2, 37 },
            new int[] { 26, 4, 43, 1, 44 }
        };

        private static readonly int[][] Align = new int[][]
        {
            new int[] { },
            new int[] { 6, 18 },
            new int[] { 6, 22 },
            new int[] { 6, 26 },
            new int[] { 6, 30 },
            new int[] { 6, 34 },
            new int[] { 6, 22, 38 },
            new int[] { 6, 24, 42 },
            new int[] { 6, 26, 46 },
            new int[] { 6, 28, 50 }
        };

        /// <summary>Largest text (in bytes) that fits.</summary>
        public const int MaxBytes = 213;

        private static int DataCodewords(int version)
        {
            int[] b = Blocks[version - 1];
            return b[1] * b[2] + b[3] * b[4];
        }

        /// <summary>The module matrix of the text: result[y, x] is true for a dark module (no quiet zone).</summary>
        public static bool[,] Encode(string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            int version = 0;
            for (int v = 1; v <= 10; v++)
            {
                int countBits = v <= 9 ? 8 : 16;
                if (4 + countBits + bytes.Length * 8 <= DataCodewords(v) * 8) { version = v; break; }
            }
            if (version == 0) throw new ArgumentException("text too long for the QR encoder");

            byte[] data = BuildData(bytes, version);
            byte[] all = AddEcc(data, version);
            int size = 17 + 4 * version;
            bool[,] modules = new bool[size, size];
            bool[,] isFn = new bool[size, size];
            DrawFunctionPatterns(modules, isFn, version);
            DrawCodewords(modules, isFn, all);

            int bestMask = 0;
            int bestPenalty = int.MaxValue;
            for (int mask = 0; mask < 8; mask++)
            {
                ApplyMask(modules, isFn, mask);
                DrawFormat(modules, isFn, mask);
                int p = Penalty(modules);
                if (p < bestPenalty) { bestPenalty = p; bestMask = mask; }
                ApplyMask(modules, isFn, mask); // undo (xor)
            }
            ApplyMask(modules, isFn, bestMask);
            DrawFormat(modules, isFn, bestMask);
            return modules;
        }

        private static byte[] BuildData(byte[] bytes, int version)
        {
            int capBits = DataCodewords(version) * 8;
            bool[] bits = new bool[capBits + 8];
            int n = 0;
            n = Put(bits, n, 4, 4); // byte mode 0100
            n = Put(bits, n, bytes.Length, version <= 9 ? 8 : 16);
            for (int i = 0; i < bytes.Length; i++) n = Put(bits, n, bytes[i], 8);
            int term = Math.Min(4, capBits - n);
            n += term;
            while (n % 8 != 0) n++;
            byte[] result = new byte[capBits / 8];
            for (int i = 0; i < n; i++) if (bits[i]) result[i >> 3] |= (byte)(0x80 >> (i & 7));
            int pad = 0xEC;
            for (int i = n / 8; i < result.Length; i++)
            {
                result[i] = (byte)pad;
                pad = pad == 0xEC ? 0x11 : 0xEC;
            }
            return result;
        }

        private static int Put(bool[] bits, int n, int value, int count)
        {
            for (int i = count - 1; i >= 0; i--) bits[n++] = ((value >> i) & 1) != 0;
            return n;
        }

        // ---- Reed-Solomon over GF(256), polynomial 0x11D ----
        private static byte[] Exp = new byte[512];
        private static byte[] Log = new byte[256];

        static QrEncoder()
        {
            int x = 1;
            for (int i = 0; i < 255; i++)
            {
                Exp[i] = (byte)x;
                Log[x] = (byte)i;
                x <<= 1;
                if (x >= 256) x ^= 0x11D;
            }
            for (int i = 255; i < 512; i++) Exp[i] = Exp[i - 255];
        }

        private static int Mul(int a, int b)
        {
            if (a == 0 || b == 0) return 0;
            return Exp[Log[a] + Log[b]];
        }

        private static byte[] RsGenerator(int degree)
        {
            byte[] g = new byte[degree];
            g[degree - 1] = 1;
            int root = 1;
            for (int i = 0; i < degree; i++)
            {
                for (int j = 0; j < degree; j++)
                {
                    g[j] = (byte)Mul(g[j], root);
                    if (j + 1 < degree) g[j] ^= g[j + 1];
                }
                root = Mul(root, 2);
            }
            return g;
        }

        private static byte[] RsRemainder(byte[] data, int start, int len, byte[] gen)
        {
            byte[] rem = new byte[gen.Length];
            for (int i = 0; i < len; i++)
            {
                int factor = data[start + i] ^ rem[0];
                Array.Copy(rem, 1, rem, 0, rem.Length - 1);
                rem[rem.Length - 1] = 0;
                for (int j = 0; j < rem.Length; j++) rem[j] ^= (byte)Mul(gen[j], factor);
            }
            return rem;
        }

        private static byte[] AddEcc(byte[] data, int version)
        {
            int[] b = Blocks[version - 1];
            int eccLen = b[0];
            int numBlocks = b[1] + b[3];
            byte[] gen = RsGenerator(eccLen);
            byte[][] dataBlocks = new byte[numBlocks][];
            byte[][] eccBlocks = new byte[numBlocks][];
            int k = 0;
            for (int i = 0; i < numBlocks; i++)
            {
                int len = i < b[1] ? b[2] : b[4];
                dataBlocks[i] = new byte[len];
                Array.Copy(data, k, dataBlocks[i], 0, len);
                eccBlocks[i] = RsRemainder(data, k, len, gen);
                k += len;
            }
            int maxLen = b[3] > 0 ? b[4] : b[2];
            byte[] result = new byte[data.Length + eccLen * numBlocks];
            int r = 0;
            for (int i = 0; i < maxLen; i++)
                for (int j = 0; j < numBlocks; j++)
                    if (i < dataBlocks[j].Length) result[r++] = dataBlocks[j][i];
            for (int i = 0; i < eccLen; i++)
                for (int j = 0; j < numBlocks; j++) result[r++] = eccBlocks[j][i];
            return result;
        }

        // ---- the matrix ----
        private static void SetFn(bool[,] m, bool[,] fn, int x, int y, bool dark)
        {
            m[y, x] = dark;
            fn[y, x] = true;
        }

        private static void DrawFinder(bool[,] m, bool[,] fn, int cx, int cy)
        {
            int size = m.GetLength(0);
            for (int dy = -4; dy <= 4; dy++)
                for (int dx = -4; dx <= 4; dx++)
                {
                    int dist = Math.Max(Math.Abs(dx), Math.Abs(dy));
                    int xx = cx + dx, yy = cy + dy;
                    if (xx >= 0 && xx < size && yy >= 0 && yy < size) SetFn(m, fn, xx, yy, dist != 2 && dist != 4);
                }
        }

        private static void DrawAlign(bool[,] m, bool[,] fn, int cx, int cy)
        {
            for (int dy = -2; dy <= 2; dy++)
                for (int dx = -2; dx <= 2; dx++)
                    SetFn(m, fn, cx + dx, cy + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
        }

        private static void DrawFunctionPatterns(bool[,] m, bool[,] fn, int version)
        {
            int size = m.GetLength(0);
            for (int i = 0; i < size; i++)
            {
                SetFn(m, fn, 6, i, i % 2 == 0);
                SetFn(m, fn, i, 6, i % 2 == 0);
            }
            DrawFinder(m, fn, 3, 3);
            DrawFinder(m, fn, size - 4, 3);
            DrawFinder(m, fn, 3, size - 4);
            int[] pos = Align[version - 1];
            int n = pos.Length;
            for (int i = 0; i < n; i++)
                for (int j = 0; j < n; j++)
                {
                    if ((i == 0 && j == 0) || (i == 0 && j == n - 1) || (i == n - 1 && j == 0)) continue;
                    DrawAlign(m, fn, pos[i], pos[j]);
                }
            DrawFormat(m, fn, 0); // reserve the area; redrawn with the real mask
            if (version >= 7)
            {
                int rem = version;
                for (int i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
                int bits = (version << 12) | rem;
                for (int i = 0; i < 18; i++)
                {
                    bool dark = ((bits >> i) & 1) != 0;
                    int a = size - 11 + i % 3, bb = i / 3;
                    SetFn(m, fn, a, bb, dark);
                    SetFn(m, fn, bb, a, dark);
                }
            }
        }

        private static void DrawFormat(bool[,] m, bool[,] fn, int mask)
        {
            int size = m.GetLength(0);
            int data = mask; // error correction level M = 00
            int rem = data;
            for (int i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
            int bits = ((data << 10) | rem) ^ 0x5412;
            for (int i = 0; i <= 5; i++) SetFn(m, fn, 8, i, ((bits >> i) & 1) != 0);
            SetFn(m, fn, 8, 7, ((bits >> 6) & 1) != 0);
            SetFn(m, fn, 8, 8, ((bits >> 7) & 1) != 0);
            SetFn(m, fn, 7, 8, ((bits >> 8) & 1) != 0);
            for (int i = 9; i < 15; i++) SetFn(m, fn, 14 - i, 8, ((bits >> i) & 1) != 0);
            for (int i = 0; i < 8; i++) SetFn(m, fn, size - 1 - i, 8, ((bits >> i) & 1) != 0);
            for (int i = 8; i < 15; i++) SetFn(m, fn, 8, size - 15 + i, ((bits >> i) & 1) != 0);
            SetFn(m, fn, 8, size - 8, true);
        }

        private static void DrawCodewords(bool[,] m, bool[,] fn, byte[] data)
        {
            int size = m.GetLength(0);
            int i = 0;
            int total = data.Length * 8;
            for (int right = size - 1; right >= 1; right -= 2)
            {
                if (right == 6) right = 5;
                for (int vert = 0; vert < size; vert++)
                    for (int j = 0; j < 2; j++)
                    {
                        int x = right - j;
                        bool upward = ((right + 1) & 2) == 0;
                        int y = upward ? size - 1 - vert : vert;
                        if (!fn[y, x] && i < total)
                        {
                            m[y, x] = ((data[i >> 3] >> (7 - (i & 7))) & 1) != 0;
                            i++;
                        }
                    }
            }
        }

        private static void ApplyMask(bool[,] m, bool[,] fn, int mask)
        {
            int size = m.GetLength(0);
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++)
                {
                    bool invert;
                    switch (mask)
                    {
                        case 0: invert = (x + y) % 2 == 0; break;
                        case 1: invert = y % 2 == 0; break;
                        case 2: invert = x % 3 == 0; break;
                        case 3: invert = (x + y) % 3 == 0; break;
                        case 4: invert = (x / 3 + y / 2) % 2 == 0; break;
                        case 5: invert = x * y % 2 + x * y % 3 == 0; break;
                        case 6: invert = (x * y % 2 + x * y % 3) % 2 == 0; break;
                        default: invert = ((x + y) % 2 + x * y % 3) % 2 == 0; break;
                    }
                    if (invert && !fn[y, x]) m[y, x] = !m[y, x];
                }
        }

        private static int Penalty(bool[,] m)
        {
            int size = m.GetLength(0);
            int result = 0;
            int dark = 0;
            for (int pass = 0; pass < 2; pass++)
            {
                for (int a = 0; a < size; a++)
                {
                    int run = 0;
                    bool prev = false;
                    int pat = 0; // last 11 modules
                    for (int b = 0; b < size; b++)
                    {
                        bool c = pass == 0 ? m[a, b] : m[b, a];
                        if (pass == 0 && c) dark++;
                        if (b > 0 && c == prev) run++;
                        else
                        {
                            if (run >= 5) result += 3 + (run - 5);
                            run = 1;
                        }
                        prev = c;
                        pat = ((pat << 1) | (c ? 1 : 0)) & 0x7FF;
                        if (b >= 10 && (pat == 0x5D0 || pat == 0x05D)) result += 40;
                    }
                    if (run >= 5) result += 3 + (run - 5);
                }
            }
            for (int y = 0; y + 1 < size; y++)
                for (int x = 0; x + 1 < size; x++)
                    if (m[y, x] == m[y, x + 1] && m[y, x] == m[y + 1, x] && m[y, x] == m[y + 1, x + 1]) result += 3;
            int totalModules = size * size;
            int k = (Math.Abs(dark * 20 - totalModules * 10) + totalModules - 1) / totalModules - 1;
            if (k > 0) result += k * 10;
            return result;
        }
    }
}
