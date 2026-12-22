using System;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace GoldFlow.Server.Erp
{
    /// <summary>
    /// What a statement from the ERP module may be (stage 14, docs/specs/gold-flow-server.md §4): one SELECT or WITH, nothing else. The
    /// old script (public/hashavshevet/hash-query.ps1) checked only the first word; here, on top of that: no ";" and no comment anywhere,
    /// and outside string literals no word that writes, runs, changes a setting or reaches outside the database. The module's own copy
    /// (app/src/erp-hashavshevet/sql-guard.mjs) has the same rules; a test holds every statement of the port to both.
    /// </summary>
    public static class SqlGuard
    {
        static readonly Regex First = new Regex(@"^\s*(select|with)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        static readonly Regex Literal = new Regex(@"N?'(?:[^']|'')*'", RegexOptions.CultureInvariant);
        public static readonly string[] Words =
        {
            "insert", "update", "delete", "merge", "drop", "alter", "create", "truncate", "exec", "execute", "grant", "revoke", "deny",
            "into", "openrowset", "opendatasource", "openquery", "openxml", "bulk", "backup", "restore", "dbcc", "shutdown", "kill",
            "reconfigure", "waitfor", "use", "declare", "set", "begin", "commit", "rollback", "save", "go", "readtext", "writetext", "updatetext",
        };
        static readonly Regex Word = new Regex(@"\b(" + string.Join("|", Words) + @"|xp_\w*|sp_\w*)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        /// <returns>null when the statement may run, else why not</returns>
        public static string Check(string sql)
        {
            if (string.IsNullOrWhiteSpace(sql)) return "empty";
            if (sql.Length > 20000) return "too long";
            if (!First.IsMatch(sql)) return "only SELECT";
            var outside = Literal.Replace(sql, "0");
            if (outside.IndexOf('\'') >= 0) return "an open string";
            if (outside.Contains(";")) return "more than one statement";
            if (outside.Contains("--") || outside.Contains("/*")) return "a comment";
            var m = Word.Match(outside);
            if (m.Success) return "the word " + m.Value.ToLowerInvariant();
            return null;
        }
    }

    /// <summary>A parameter as the old script bound it: a whole number as int, anything else as nvarchar(200).</summary>
    public sealed class SqlParam
    {
        public string Name;
        public bool IsInt;
        public int Int;
        public string Text;

        static readonly Regex NameRe = new Regex(@"^[A-Za-z][A-Za-z0-9]{0,30}$", RegexOptions.CultureInvariant);

        /// <summary>{ name: { t: "int", v: 5 } | { t: "str", v: "x" } } from the module; throws FormatException on anything else</summary>
        public static List<SqlParam> From(Dictionary<string, object> o)
        {
            var list = new List<SqlParam>();
            if (o == null) return list;
            if (o.Count > 60) throw new FormatException("too many parameters");
            foreach (var kv in o)
            {
                if (!NameRe.IsMatch(kv.Key)) throw new FormatException("a parameter name");
                var p = kv.Value as Dictionary<string, object>;
                if (p == null) throw new FormatException("a parameter");
                var t = Json.Str(p, "t");
                object v;
                p.TryGetValue("v", out v);
                if (t == "int")
                {
                    if (!(v is double)) throw new FormatException("an int parameter");
                    var d = (double)v;
                    if (d != Math.Floor(d) || d > int.MaxValue || d < int.MinValue) throw new FormatException("an int parameter");
                    list.Add(new SqlParam { Name = kv.Key, IsInt = true, Int = (int)d });
                }
                else if (t == "str")
                {
                    if (v != null && !(v is string)) throw new FormatException("a text parameter");
                    list.Add(new SqlParam { Name = kv.Key, Text = (string)v ?? "" });
                }
                else throw new FormatException("a parameter type");
            }
            return list;
        }
    }

    /// <summary>Where and as whom the queries connect: the old script's own choice, read from its own file, never changed.</summary>
    public static class ErpSqlConnection
    {
        public const string DefaultServer = @"localhost\WIZSOFT";
        public const string DefaultDatabase = "OT2016";

        /// <summary>the old script's config: %ProgramData%\GoldFlow\hash-query.json (sqlUser, sqlPass = DPAPI LocalMachine, base64)</summary>
        public static string QueryConfigFile(Func<string, string> env = null)
        {
            env = env ?? Environment.GetEnvironmentVariable;
            return (env("ProgramData") ?? @"C:\ProgramData").TrimEnd('\\') + @"\GoldFlow\hash-query.json";
        }

        /// <summary>
        /// The connection string, as hash-query.ps1's ConnectionString builds it: the SQL login goldflow_read (db_datareader) when its
        /// file has one, else this service's Windows account. ApplicationIntent=ReadOnly, 8 s to connect. `who` says which, for the state.
        /// </summary>
        public static string Build(string server, string database, string queryConfigJson, Func<byte[], byte[]> unprotect, out string who)
        {
            var b = new SqlConnectionStringBuilder
            {
                DataSource = string.IsNullOrWhiteSpace(server) ? DefaultServer : server,
                InitialCatalog = string.IsNullOrWhiteSpace(database) ? DefaultDatabase : database,
                ConnectTimeout = 8,
                ApplicationIntent = ApplicationIntent.ReadOnly,
                ApplicationName = "GOLD FLOW Server erp-hashavshevet (read only)",
                Pooling = false,
            };
            who = "windows";
            if (!string.IsNullOrWhiteSpace(queryConfigJson))
            {
                var q = Json.ParseObject(queryConfigJson);
                var user = Json.Str(q, "sqlUser");
                var pass = Json.Str(q, "sqlPass");
                if (!string.IsNullOrEmpty(user) && !string.IsNullOrEmpty(pass))
                {
                    b.UserID = user;
                    b.Password = Encoding.UTF8.GetString(unprotect(Convert.FromBase64String(pass)));
                    who = "sql:" + user;
                    return b.ConnectionString;
                }
            }
            b.IntegratedSecurity = true;
            return b.ConnectionString;
        }

        public static byte[] UnprotectMachine(byte[] data)
        {
            return ProtectedData.Unprotect(data, null, DataProtectionScope.LocalMachine);
        }
    }

    /// <summary>
    /// Rows → the JSON the module gets, value by value as the old script turned them before ConvertTo-Json: DBNull → null, a date →
    /// "s" (yyyy-MM-ddTHH:mm:ss), a decimal → a double, bytes → null. Numbers are written "R", as PowerShell 5.1 writes them.
    /// </summary>
    public static class SqlRows
    {
        public static string Value(object v)
        {
            if (v == null || v is DBNull) return "null";
            if (v is string) return Json.Quote((string)v);
            if (v is DateTime) return Json.Quote(((DateTime)v).ToString("s", CultureInfo.InvariantCulture));
            if (v is decimal) return Number((double)(decimal)v);
            if (v is double) return Number((double)v);
            if (v is float) return ((float)v).ToString("R", CultureInfo.InvariantCulture);
            if (v is bool) return (bool)v ? "true" : "false";
            if (v is int || v is long || v is short || v is byte || v is sbyte || v is ushort || v is uint || v is ulong)
                return Convert.ToString(v, CultureInfo.InvariantCulture);
            if (v is byte[]) return "null";
            if (v is Guid) return Json.Quote(v.ToString());
            return Json.Quote(Convert.ToString(v, CultureInfo.InvariantCulture));
        }

        static string Number(double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) return "null";
            return d.ToString("R", CultureInfo.InvariantCulture);
        }

        public static string Write(DataTable t, int cap)
        {
            if (t.Rows.Count > cap) throw new InvalidOperationException("more than " + cap + " rows");
            var b = new StringBuilder("[");
            var cols = t.Columns.Cast<DataColumn>().ToList();
            for (var i = 0; i < t.Rows.Count; i++)
            {
                if (i > 0) b.Append(',');
                b.Append('{');
                for (var c = 0; c < cols.Count; c++)
                {
                    if (c > 0) b.Append(',');
                    b.Append(Json.Quote(cols[c].ColumnName)).Append(':').Append(Value(t.Rows[i][c]));
                }
                b.Append('}');
            }
            return b.Append(']').ToString();
        }
    }

    /// <summary>What runs a checked statement; the real one is SqlRunner, the tests give a stand-in.</summary>
    public interface ISqlRunner
    {
        /// <summary>the rows as a JSON array; throws on an SQL error</summary>
        string Run(string sql, IList<SqlParam> ps);
        string Who { get; }
    }

    /// <summary>
    /// The real runner: SqlClient (part of .NET Framework), one connection kept open as the old script did and closed after an error.
    /// Every statement runs inside a transaction at READ UNCOMMITTED (no lock on tables Hashavshevet writes) that is always rolled
    /// back, with the old 40 s command timeout and a row cap.
    /// </summary>
    public sealed class SqlRunner : ISqlRunner, IDisposable
    {
        public const int RowCap = 50000;
        readonly Func<string> connectionString;
        SqlConnection cn;
        string who = "not connected";

        public SqlRunner(Func<string> connectionString) { this.connectionString = connectionString; }

        public string Who { get { return who; } }

        public string Run(string sql, IList<SqlParam> ps)
        {
            try
            {
                if (cn == null || cn.State != ConnectionState.Open)
                {
                    Close();
                    cn = new SqlConnection(connectionString());
                    cn.Open();
                }
                using (var tx = cn.BeginTransaction(IsolationLevel.ReadUncommitted))
                {
                    try
                    {
                        using (var cmd = cn.CreateCommand())
                        {
                            cmd.Transaction = tx;
                            cmd.CommandText = sql;
                            cmd.CommandTimeout = 40;
                            foreach (var p in ps)
                            {
                                if (p.IsInt) cmd.Parameters.Add("@" + p.Name, SqlDbType.Int).Value = p.Int;
                                else cmd.Parameters.Add("@" + p.Name, SqlDbType.NVarChar, 200).Value = p.Text;
                            }
                            var t = new DataTable { Locale = CultureInfo.InvariantCulture };
                            using (var r = cmd.ExecuteReader()) t.Load(r);
                            return SqlRows.Write(t, RowCap);
                        }
                    }
                    finally
                    {
                        // a read changes nothing; the rollback makes sure of it
                        try { tx.Rollback(); } catch (Exception) { }
                    }
                }
            }
            catch (Exception)
            {
                Close();
                throw;
            }
        }

        /// <summary>who connected, set by the caller once the connection string is built</summary>
        public void SetWho(string w) { who = w; }

        void Close()
        {
            if (cn == null) return;
            try { cn.Dispose(); } catch (Exception) { }
            cn = null;
        }

        public void Dispose() { Close(); }
    }

    /// <summary>
    /// The way between the ERP core and the runner: a {"t":"sql",…} line from the core (only the erp-hashavshevet module's, the core
    /// sends no other) → the guard → the runner, one statement at a time on its own thread → a {"t":"sql-result",…} line on the core's
    /// stdin. The log has the counts and the time, never a value, a row or an SQL error's text (it can quote a value).
    /// </summary>
    public sealed class ErpSqlBridge : IDisposable
    {
        public const string Module = "erp-hashavshevet";
        readonly ISqlRunner runner;
        readonly Action<string> reply;
        readonly HostLog log;
        readonly Queue<string> queue = new Queue<string>();
        readonly Thread worker;
        readonly Func<AccountCard, string> openAccount;
        volatile bool stopping;
        public int Ran, Refused, Failed, Accounts;

        /// <param name="openAccount">the customer-account writer (ErpAccounts.cs AccountWriter.Open); null = no write in this service</param>
        public ErpSqlBridge(ISqlRunner runner, Action<string> reply, HostLog log, Func<AccountCard, string> openAccount = null)
        {
            this.runner = runner;
            this.reply = reply;
            this.log = log;
            this.openAccount = openAccount;
            worker = new Thread(Work) { IsBackground = true, Name = "erp-sql" };
            worker.Start();
        }

        /// <summary>a line from the core (NodeCore.SqlRequested): queued, never run on the reading thread</summary>
        public void Enqueue(string line)
        {
            lock (queue)
            {
                if (queue.Count >= 50)
                {
                    Refused++;
                    var id = IdOf(line);
                    if (id != null) reply(Result(Module, id, null, "the host has 50 reads waiting"));
                    return;
                }
                queue.Enqueue(line);
                Monitor.Pulse(queue);
            }
        }

        static string IdOf(string line)
        {
            try { return Json.Str(Json.ParseObject(line), "id"); }
            catch (FormatException) { return null; }
        }

        public static string Result(string module, string id, string rows, string error)
        {
            return "{\"t\":\"sql-result\",\"module\":" + Json.Quote(module) + ",\"id\":" + Json.Quote(id) +
                (error == null ? ",\"ok\":true,\"rows\":" + rows : ",\"ok\":false,\"error\":" + Json.Quote(error)) + "}";
        }

        /// <summary>one line, start to end: the answer line to give the core (or null when the line cannot be answered at all)</summary>
        public string Handle(string line)
        {
            Dictionary<string, object> o;
            try { o = Json.ParseObject(line); }
            catch (FormatException) { Refused++; return null; }
            var id = Json.Str(o, "id");
            var module = Json.Str(o, "module");
            if (id == null || id.Length > 40) { Refused++; return null; }
            if (module != Module) { Refused++; return Result(module ?? "", id, null, "only the Hashavshevet module reads"); }
            // the one write (the owner 13.12, path B): a new customer account, by the host's own fixed statement (ErpAccounts.cs), never SQL text
            if (o.ContainsKey("write")) return Write(module, id, o);
            var sql = Json.Str(o, "sql");
            var why = SqlGuard.Check(sql);
            if (why != null)
            {
                Refused++;
                if (log != null) log.Warn("SQL_REFUSED", why);
                return Result(module, id, null, "refused by the host: " + why);
            }
            List<SqlParam> ps;
            try { ps = SqlParam.From(Json.Obj(o, "params")); }
            catch (FormatException e) { Refused++; return Result(module, id, null, "refused by the host: " + e.Message); }
            var sw = Stopwatch.StartNew();
            try
            {
                var rows = runner.Run(sql, ps);
                Ran++;
                return Result(module, id, rows, null);
            }
            catch (Exception e)
            {
                Failed++;
                var sqlErr = e as SqlException;
                if (log != null) log.Warn("SQL_FAILED", e.GetType().Name + (sqlErr != null ? " " + sqlErr.Number.ToString(CultureInfo.InvariantCulture) : "") + " after " + sw.ElapsedMilliseconds + " ms");
                // the message goes back to the module, which sends the site only its first 160 characters, as the old script answered
                return Result(module, id, null, e.Message);
            }
        }

        /// <summary>{"write":"account-open","account":{key,name,address,city,phone,email,taxId}} → the writer's answer as the one row</summary>
        string Write(string module, string id, Dictionary<string, object> o)
        {
            if (Json.Str(o, "write") != "account-open") { Refused++; return Result(module, id, null, "refused by the host: the only write is account-open"); }
            if (openAccount == null) { Refused++; return Result(module, id, null, "refused by the host: no account writer in this service"); }
            AccountCard card;
            try { card = AccountCard.From(Json.Obj(o, "account")); }
            catch (FormatException e) { Refused++; return Result(module, id, null, "refused by the host: " + e.Message); }
            var sw = Stopwatch.StartNew();
            try
            {
                var answer = openAccount(card);
                Accounts++;
                // the key and the outcome only: never the name, the tax id or an SQL message (they can quote a value)
                if (log != null) log.Info("ACCOUNT_OPEN", Json.Str(Json.ParseObject(answer), "outcome") + " key " + card.Key + " after " + sw.ElapsedMilliseconds + " ms");
                return Result(module, id, "[" + answer + "]", null);
            }
            catch (Exception e)
            {
                Failed++;
                var sqlErr = e as SqlException;
                if (log != null) log.Warn("ACCOUNT_FAILED", e.GetType().Name + (sqlErr != null ? " " + sqlErr.Number.ToString(CultureInfo.InvariantCulture) : "") + " key " + card.Key + " after " + sw.ElapsedMilliseconds + " ms");
                return Result(module, id, null, e.Message);
            }
        }

        void Work()
        {
            while (!stopping)
            {
                string line;
                lock (queue)
                {
                    while (queue.Count == 0 && !stopping) Monitor.Wait(queue, 1000);
                    if (stopping) return;
                    line = queue.Dequeue();
                }
                string answer;
                try { answer = Handle(line); }
                catch (Exception e) { answer = null; if (log != null) log.Error("SQL_BRIDGE", e.GetType().Name); }
                if (answer != null) reply(answer);
            }
        }

        public void Dispose()
        {
            stopping = true;
            lock (queue) Monitor.PulseAll(queue);
            var d = runner as IDisposable;
            if (d != null) d.Dispose();
        }
    }
}
