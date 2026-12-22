using System;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace GoldFlow.Server.Discovery
{
    /// <summary>
    /// SNMP v1, community "public", one read-only GET of sysDescr.0 (1.3.6.1.2.1.1.1.0) over UDP 161 (spec §4). The request is built by
    /// hand (BER) and the answer read by hand: no library, no native code. It never sets anything.
    /// </summary>
    public static class Snmp
    {
        static readonly byte[] SysDescrOid = { 0x2B, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00 };

        public static byte[] BuildGet(string community, int requestId)
        {
            var comm = Encoding.ASCII.GetBytes(community);
            var varbind = Tlv(0x30, Tlv(0x06, SysDescrOid), new byte[] { 0x05, 0x00 });
            var pdu = Tlv(0xA0, Tlv(0x02, Int(requestId)), Tlv(0x02, new byte[] { 0 }), Tlv(0x02, new byte[] { 0 }), Tlv(0x30, varbind));
            return Tlv(0x30, Tlv(0x02, new byte[] { 0 }), Tlv(0x04, comm), pdu);
        }

        static byte[] Int(int v)
        {
            return new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v };
        }

        static byte[] Tlv(byte tag, params byte[][] parts)
        {
            var len = 0;
            foreach (var p in parts) len += p.Length;
            byte[] head;
            if (len < 128) head = new[] { tag, (byte)len };
            else if (len < 256) head = new[] { tag, (byte)0x81, (byte)len };
            else head = new[] { tag, (byte)0x82, (byte)(len >> 8), (byte)len };
            var all = new byte[head.Length + len];
            Buffer.BlockCopy(head, 0, all, 0, head.Length);
            var at = head.Length;
            foreach (var p in parts) { Buffer.BlockCopy(p, 0, all, at, p.Length); at += p.Length; }
            return all;
        }

        /// <summary>The sysDescr text of a GetResponse, or null (not a v1 response, an error status, no string value).</summary>
        public static string ParseSysDescr(byte[] data, int length)
        {
            try
            {
                var p = 0;
                int tag, start, len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x30) return null;
                p = start;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x02) return null; // version
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x04) return null; // community
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0xA2) return null; // GetResponse
                p = start;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x02) return null; // request id
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x02 || len != 1 || data[start] != 0) return null; // error status
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x02) return null; // error index
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x30) return null; // varbind list
                p = start;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x30) return null; // varbind
                p = start;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x06) return null; // oid
                p = start + len;
                if (!Read(data, length, ref p, out tag, out start, out len) || tag != 0x04) return null; // the string
                return PrinterFinding.Clip(Encoding.GetEncoding(28591).GetString(data, start, len), 160);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>one BER element at p: its tag, where its content starts and how long it is; p moves past the header only</summary>
        static bool Read(byte[] d, int n, ref int p, out int tag, out int start, out int len)
        {
            tag = start = len = 0;
            if (p + 2 > n) return false;
            tag = d[p++];
            int l = d[p++];
            if (l >= 0x80)
            {
                var bytes = l & 0x7F;
                if (bytes < 1 || bytes > 2 || p + bytes > n) return false;
                l = 0;
                for (var i = 0; i < bytes; i++) l = (l << 8) | d[p++];
            }
            start = p;
            len = l;
            return start + len <= n;
        }

        /// <summary>Ask one host. Null when it does not answer in time (most hosts do not run SNMP).</summary>
        public static string GetSysDescr(string ip, int port, int timeoutMs)
        {
            try
            {
                using (var udp = new UdpClient())
                {
                    udp.Client.ReceiveTimeout = timeoutMs;
                    udp.Client.SendTimeout = timeoutMs;
                    var rid = new Random().Next(1, int.MaxValue);
                    var req = BuildGet("public", rid);
                    var ep = new IPEndPoint(IPAddress.Parse(ip), port);
                    udp.Send(req, req.Length, ep);
                    var from = new IPEndPoint(IPAddress.Any, 0);
                    var answer = udp.Receive(ref from);
                    return ParseSysDescr(answer, answer.Length);
                }
            }
            catch (Exception)
            {
                return null;
            }
        }
    }
}
