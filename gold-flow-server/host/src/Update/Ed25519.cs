using System;
using System.Numerics;
using System.Security.Cryptography;

namespace GoldFlow.Server.Update
{
    /// <summary>
    /// Ed25519 signature checking (RFC 8032 §5.1.7), the release key's algorithm (docs/specs/gold-flow-server.md §7). .NET Framework 4.8
    /// has none built in, and the host takes no library, so this is the RFC's reference arithmetic on BigInteger: slow (tens of ms) and
    /// plain, which is right for a check made once per update and once per start. Verify only: no signing key ever exists on a server.
    /// Tested with RFC 8032's vectors and with manifests signed by Node (test/fixtures/release).
    /// </summary>
    public static class Ed25519
    {
        static readonly BigInteger P = BigInteger.Pow(2, 255) - 19;
        static readonly BigInteger L = BigInteger.Pow(2, 252) + BigInteger.Parse("27742317777372353535851937790883648493");
        static readonly BigInteger D = Mod(-121665 * Inv(121666));
        static readonly BigInteger SqrtM1 = BigInteger.ModPow(2, (P - 1) / 4, P);
        static readonly BigInteger[] G = Base();

        static BigInteger[] Base()
        {
            var gy = Mod(4 * Inv(5));
            var gx = RecoverX(gy, 0).Value;
            return new[] { gx, gy, BigInteger.One, Mod(gx * gy) };
        }

        static BigInteger Mod(BigInteger a)
        {
            var r = BigInteger.Remainder(a, P);
            return r.Sign < 0 ? r + P : r;
        }

        static BigInteger Inv(BigInteger a) { return BigInteger.ModPow(Mod(a), P - 2, P); }

        static BigInteger? RecoverX(BigInteger y, int sign)
        {
            if (y >= P) return null;
            var x2 = Mod((y * y - 1) * Inv(D * y * y + 1));
            if (x2.IsZero) return sign != 0 ? (BigInteger?)null : BigInteger.Zero;
            var x = BigInteger.ModPow(x2, (P + 3) / 8, P);
            if (!Mod(x * x - x2).IsZero) x = Mod(x * SqrtM1);
            if (!Mod(x * x - x2).IsZero) return null;
            if ((x.IsEven ? 0 : 1) != sign) x = P - x;
            return x;
        }

        static BigInteger[] Add(BigInteger[] p, BigInteger[] q)
        {
            var a = Mod((p[1] - p[0]) * (q[1] - q[0]));
            var b = Mod((p[1] + p[0]) * (q[1] + q[0]));
            var c = Mod(2 * p[3] * q[3] * D);
            var d = Mod(2 * p[2] * q[2]);
            BigInteger e = b - a, f = d - c, g = d + c, h = b + a;
            return new[] { Mod(e * f), Mod(g * h), Mod(f * g), Mod(e * h) };
        }

        static BigInteger[] Mul(BigInteger s, BigInteger[] p)
        {
            var q = new[] { BigInteger.Zero, BigInteger.One, BigInteger.One, BigInteger.Zero };
            while (s.Sign > 0)
            {
                if (!s.IsEven) q = Add(q, p);
                p = Add(p, p);
                s >>= 1;
            }
            return q;
        }

        static bool Equal(BigInteger[] p, BigInteger[] q)
        {
            return Mod(p[0] * q[2] - q[0] * p[2]).IsZero && Mod(p[1] * q[2] - q[1] * p[2]).IsZero;
        }

        /// <summary>little-endian unsigned</summary>
        static BigInteger Le(byte[] b, int offset, int count)
        {
            var bytes = new byte[count + 1];
            Buffer.BlockCopy(b, offset, bytes, 0, count);
            return new BigInteger(bytes);
        }

        static BigInteger[] Decompress(byte[] b, int offset)
        {
            var y = Le(b, offset, 32);
            var sign = (int)(y >> 255);
            y &= (BigInteger.One << 255) - 1;
            var x = RecoverX(y, sign);
            if (!x.HasValue) return null;
            return new[] { x.Value, y, BigInteger.One, Mod(x.Value * y) };
        }

        /// <summary>true when signature (64 bytes) is publicKey's (32 bytes) signature of message</summary>
        public static bool Verify(byte[] publicKey, byte[] message, byte[] signature)
        {
            if (publicKey == null || publicKey.Length != 32 || signature == null || signature.Length != 64 || message == null) return false;
            var a = Decompress(publicKey, 0);
            var r = Decompress(signature, 0);
            if (a == null || r == null) return false;
            var s = Le(signature, 32, 32);
            if (s >= L) return false;
            byte[] h;
            using (var sha = SHA512.Create())
            {
                var buf = new byte[64 + message.Length];
                Buffer.BlockCopy(signature, 0, buf, 0, 32);
                Buffer.BlockCopy(publicKey, 0, buf, 32, 32);
                Buffer.BlockCopy(message, 0, buf, 64, message.Length);
                h = sha.ComputeHash(buf);
            }
            var k = BigInteger.Remainder(Le(h, 0, 64), L);
            return Equal(Mul(s, G), Add(r, Mul(k, a)));
        }
    }
}
