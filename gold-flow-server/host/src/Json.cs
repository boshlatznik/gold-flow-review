using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace GoldFlow.Server
{
    /// <summary>
    /// The little JSON the host writes (state, its own config) and reads (the setup's own files, the site's answers). No library: nothing
    /// to fetch, nothing to sign besides us. Parse gives Dictionary&lt;string, object&gt;, List&lt;object&gt;, string, double, bool or null.
    /// </summary>
    public static class Json
    {
        public static string Quote(string s)
        {
            if (s == null) return "null";
            var b = new StringBuilder(s.Length + 2);
            b.Append('"');
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': b.Append("\\\""); break;
                    case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break;
                    case '\r': b.Append("\\r"); break;
                    case '\t': b.Append("\\t"); break;
                    default:
                        if (c < 0x20 || c == (char)0x2028 || c == (char)0x2029) b.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else b.Append(c);
                        break;
                }
            }
            return b.Append('"').ToString();
        }

        public static string Array(IEnumerable<string> items)
        {
            var b = new StringBuilder("[");
            var first = true;
            foreach (var i in items)
            {
                if (!first) b.Append(',');
                b.Append(Quote(i));
                first = false;
            }
            return b.Append(']').ToString();
        }
    
        /// <summary>One JSON value, the whole text (a leading BOM is skipped). Throws FormatException on anything else.</summary>
        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("no text");
            var i = 0;
            while (i < text.Length && text[i] == '\uFEFF') i++;
            var v = Value(text, ref i, 0);
            Ws(text, ref i);
            if (i != text.Length) throw new FormatException("text after the JSON value at " + i);
            return v;
        }

        /// <summary>The object, or a FormatException.</summary>
        public static Dictionary<string, object> ParseObject(string text)
        {
            var o = Parse(text) as Dictionary<string, object>;
            if (o == null) throw new FormatException("not a JSON object");
            return o;
        }

        public static string Str(Dictionary<string, object> o, string key)
        {
            object v;
            return o != null && o.TryGetValue(key, out v) ? v as string : null;
        }

        public static List<string> Strings(Dictionary<string, object> o, string key)
        {
            object v;
            var list = new List<string>();
            if (o == null || !o.TryGetValue(key, out v) || !(v is List<object>)) return list;
            foreach (var x in (List<object>)v)
                if (x is string && !list.Contains((string)x)) list.Add((string)x);
            return list;
        }

        public static Dictionary<string, object> Obj(Dictionary<string, object> o, string key)
        {
            object v;
            return o != null && o.TryGetValue(key, out v) ? v as Dictionary<string, object> : null;
        }

        static void Ws(string s, ref int i)
        {
            while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
        }

        static object Value(string s, ref int i, int depth)
        {
            if (depth > 64) throw new FormatException("JSON nested too deep");
            Ws(s, ref i);
            if (i >= s.Length) throw new FormatException("unexpected end of JSON");
            var c = s[i];
            if (c == '{')
            {
                i++;
                var o = new Dictionary<string, object>();
                Ws(s, ref i);
                if (i < s.Length && s[i] == '}') { i++; return o; }
                while (true)
                {
                    Ws(s, ref i);
                    if (i >= s.Length || s[i] != '"') throw new FormatException("expected a key at " + i);
                    var k = StringAt(s, ref i);
                    Ws(s, ref i);
                    if (i >= s.Length || s[i] != ':') throw new FormatException("expected ':' at " + i);
                    i++;
                    o[k] = Value(s, ref i, depth + 1);
                    Ws(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == '}') { i++; return o; }
                    throw new FormatException("expected ',' or '}' at " + i);
                }
            }
            if (c == '[')
            {
                i++;
                var a = new List<object>();
                Ws(s, ref i);
                if (i < s.Length && s[i] == ']') { i++; return a; }
                while (true)
                {
                    a.Add(Value(s, ref i, depth + 1));
                    Ws(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == ']') { i++; return a; }
                    throw new FormatException("expected ',' or ']' at " + i);
                }
            }
            if (c == '"') return StringAt(s, ref i);
            if (Word(s, ref i, "true")) return true;
            if (Word(s, ref i, "false")) return false;
            if (Word(s, ref i, "null")) return null;
            var start = i;
            while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
            double d;
            if (i == start || !double.TryParse(s.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                throw new FormatException("unexpected character at " + start);
            return d;
        }

        static bool Word(string s, ref int i, string w)
        {
            if (string.CompareOrdinal(s, i, w, 0, w.Length) != 0) return false;
            i += w.Length;
            return true;
        }

        static string StringAt(string s, ref int i)
        {
            i++;
            var b = new StringBuilder();
            while (true)
            {
                if (i >= s.Length) throw new FormatException("unterminated string");
                var c = s[i++];
                if (c == '"') return b.ToString();
                if (c < 0x20) throw new FormatException("control character in a string");
                if (c != '\\') { b.Append(c); continue; }
                if (i >= s.Length) throw new FormatException("unterminated escape");
                var e = s[i++];
                switch (e)
                {
                    case '"': b.Append('"'); break;
                    case '\\': b.Append('\\'); break;
                    case '/': b.Append('/'); break;
                    case 'b': b.Append('\b'); break;
                    case 'f': b.Append('\f'); break;
                    case 'n': b.Append('\n'); break;
                    case 'r': b.Append('\r'); break;
                    case 't': b.Append('\t'); break;
                    case 'u':
                        if (i + 4 > s.Length) throw new FormatException("short \\u escape");
                        b.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                        i += 4;
                        break;
                    default: throw new FormatException("bad escape \\" + e);
                }
            }
        }

        /// <summary>Any value Parse gives (dictionary, list, string, double, bool, null) back to JSON, two-space indented.</summary>
        public static string Write(object v, string indent = "")
        {
            if (v == null) return "null";
            if (v is string) return Quote((string)v);
            if (v is bool) return (bool)v ? "true" : "false";
            if (v is double || v is int || v is long) return Convert.ToDouble(v, CultureInfo.InvariantCulture).ToString("R", CultureInfo.InvariantCulture);
            var inner = indent + "  ";
            var d = v as Dictionary<string, object>;
            if (d != null)
            {
                if (d.Count == 0) return "{}";
                var parts = new List<string>();
                foreach (var kv in d) parts.Add(inner + Quote(kv.Key) + ": " + Write(kv.Value, inner));
                return "{\n" + string.Join(",\n", parts) + "\n" + indent + "}";
            }
            var l = v as System.Collections.IEnumerable;
            if (l != null)
            {
                var items = new List<string>();
                foreach (var x in l) items.Add(Write(x, inner));
                return items.Count == 0 ? "[]" : "[" + string.Join(", ", items) + "]";
            }
            throw new FormatException("cannot write a " + v.GetType().Name + " as JSON");
        }
}
}
