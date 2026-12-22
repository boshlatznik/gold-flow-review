using System;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Erp
{
    /// <summary>
    /// A new customer account in Hashavshevet, written by GOLD FLOW Server (the owner 13.12.2026: "מנגנון שפותח את הלקוח בפתיחת ההזמנה אם הוא
    /// לא קיים"; write path B, a direct row in dbo.Accounts, "רק אם אתה בטוח ובדקת איך ניראות הטבלאות של לקוחות אחרים, ולא תשבש שום דבר!").
    /// The accounts study (accounts-study.mjs, 14.12, MAIN SERVER, OT2016) found: dbo.Accounts has 138 columns, ID is an identity,
    /// AccountKey is unique, no trigger, no foreign key, no procedure writes it, and a new customer with no document has no row in any
    /// other table. So opening an account is this one INSERT and nothing else.
    ///
    /// What is written, and only this: the statement is built here from the fixed column lists below, never from the module or the site.
    ///   • ours: the key, the name, sort group 100, address, city, phone, e-mail, tax id, credit terms 1, computerized 1, today's BDate;
    ///   • cleared: everything that belongs to one customer (bank, card, notes, contacts) or sums what happened to it (balance, sales,
    ///     obligo, blocks): NULL for text and dates, 0 for numbers;
    ///   • copied from the template, the newest customer account in sort group 100: the office's settings (balance code, currencies,
    ///     filter, VAT, report codes, flags), so a new account looks like the ones the office opens by hand.
    /// Before it writes, in one SERIALIZABLE transaction: the table has exactly the columns these lists name (another Hashavshevet version
    /// is refused, nothing is guessed), the name column is Hebrew (code page 1255), this account may INSERT, the key is free in every sort
    /// group, and no customer account (sort group 100-199) has the tax id or the exact name: then the existing key is answered and
    /// nothing is written (never two accounts for one customer). After it writes, the row is read back by its key; anything but one row
    /// with our name rolls the whole transaction back.
    /// </summary>
    public sealed class AccountCard
    {
        public string Key, Name, Address, City, Phone, Email, TaxId;

        static readonly Regex KeyRe = new Regex(@"^1\d{4}$", RegexOptions.CultureInvariant);

        public static AccountCard From(Dictionary<string, object> o)
        {
            if (o == null) throw new FormatException("no account");
            Func<string, string> s = k => { object v; return o.TryGetValue(k, out v) && v is string ? ((string)v).Trim() : ""; };
            return new AccountCard { Key = s("key"), Name = s("name"), Address = s("address"), City = s("city"), Phone = s("phone"), Email = s("email"), TaxId = s("taxId") };
        }

        /// <summary>the column widths of dbo.Accounts (study A1); a longer value is refused, never cut here (the site cuts at a word)</summary>
        public static readonly Dictionary<string, int> Width = new Dictionary<string, int>
        {
            { "AccountKey", 15 }, { "FullName", 50 }, { "Address", 50 }, { "City", 20 }, { "Phone", 30 }, { "EMail", 250 }, { "TaxFileNum", 20 },
        };

        /// <returns>null when the card may be written, else why not</returns>
        public string Check()
        {
            if (!KeyRe.IsMatch(Key ?? "")) return "the key must be a customer key 10000-19999";
            if (string.IsNullOrWhiteSpace(Name)) return "no name";
            if (Name.Length > Width["FullName"]) return "the name is longer than 50";
            if ((Address ?? "").Length > Width["Address"]) return "the address is longer than 50";
            if ((City ?? "").Length > Width["City"]) return "the city is longer than 20";
            if ((Phone ?? "").Length > Width["Phone"]) return "the phone is longer than 30";
            if ((Email ?? "").Length > Width["EMail"]) return "the e-mail is longer than 250";
            if ((TaxId ?? "").Length > Width["TaxFileNum"]) return "the tax id is longer than 20";
            foreach (var v in new[] { Name, Address, City, Phone, Email, TaxId })
                if ((v ?? "").Any(ch => ch < ' ')) return "a control character";
            return null;
        }

        /// <summary>the tax id's digits, 12 wide with leading zeros (as the SQL side compares them), or "" when it has under 7 digits</summary>
        public static string Tax12(string taxId)
        {
            var d = new string((taxId ?? "").Where(ch => ch >= '0' && ch <= '9').ToArray());
            if (d.Length < 7 || d.Length > 12) return "";
            return d.PadLeft(12, '0');
        }
    }

    public static class AccountColumns
    {
        /// <summary>written from the card (and the fixed values of a new customer)</summary>
        public static readonly string[] Ours = { "AccountKey", "FullName", "SortGroup", "Address", "City", "Phone", "EMail", "TaxFileNum", "CreditTermsCode", "Computerized", "BDate" };

        /// <summary>one customer's own text and dates: NULL in a new account</summary>
        public static readonly string[] ClearNull =
        {
            "Zip", "Country", "Fax", "WorF", "Details", "DatF1", "DatF2", "CustomerNote", "AssignKey", "DeductionValid", "BankCode", "BranchCode",
            "BankAccount", "BalanceName", "MainAccountName", "AccPass", "DeductFile", "AccEDI", "ExFile", "Pre", "PreDate", "SbCardNo", "SbMon",
            "SbYear", "SbID", "Sb4digits", "SbCvv", "SbPhone", "SbType", "SPhone", "WebSite", "CustomerID1", "CustomerID2", "KupaPhone1",
            "KupaPhone2", "Name1000", "ExPic", "MarketNetKey", "MasavEmail", "SbstrToken", "Voucher", "VoucherValid", "BlockTransDate",
            "ExtDate2", "ExtText1", "ExtText2", "TaxFileNumEntity", "BooksPermissionDate",
        };

        /// <summary>sums of what happened to one customer, its agent and its limits: 0 in a new account</summary>
        public static readonly string[] ClearZero =
        {
            "Balance", "SuF1", "SuF2", "SuF3", "SuF4", "AvgLatePay", "MaxCredit", "MaxObligo", "Agent", "DeductionPrc", "Sales", "Purchase",
            "Obligo", "SpecialItemBalance", "PointsQunt", "RntQuant", "obligoDelivery", "obligolaybuy", "SbPays", "SbMasofID", "SbCreditSW",
            "BlockJTransId", "BlockAccSum", "BlockTransOpenSum",
        };

        /// <summary>the office's settings, as the newest customer account has them</summary>
        public static readonly string[] Copy =
        {
            "BalanceCode", "TFtalDiscount", "VatExampt", "DiscountCode", "Filter", "MaxCreditCurrency", "MaxObligoCurrency", "SalesCurrency",
            "PurchaseCurrency", "MainAccount", "FixedOrderCost", "VisitPeriod", "AverageSupplyPeriod", "SDSupplyPeriod", "Dumi", "Protected",
            "CostCode", "DifferAcc", "MatchCurr", "MatchCurrFlag", "Masav", "Delivery", "DocCurr", "varietyID", "AccCutFlag", "TaxRepCode",
            "PrtTo", "RntSplitCode", "DistLine", "Distdoc", "DeductValidFor", "MivzakFlag", "LetMasavMail", "RoundType", "BooksPermission",
            "DeductType", "PartnersType", "BankRecCurr", "BankRecFlag", "MailReceipt", "BUseFID", "BlockAccProgFlag", "BlockAccDays", "HProtect",
            "ExtDate1", "ExtFlag1", "ExtFlag2", "ExtFlag3", "ExtFlag4", "MailFormatID", "ShipRicuzMail", "MailFormatIDMasav", "TaxAllow", "b2bflag",
        };

        public const string Identity = "ID";

        public static IEnumerable<string> All() { return Ours.Concat(ClearNull).Concat(ClearZero).Concat(Copy); }

        /// <returns>null when the table has exactly the columns the lists name (and its identity), else what differs</returns>
        public static string Compare(IEnumerable<string> tableColumns)
        {
            var have = new HashSet<string>(tableColumns, StringComparer.OrdinalIgnoreCase);
            var known = new HashSet<string>(All(), StringComparer.OrdinalIgnoreCase) { Identity };
            var unknown = have.Where(c => !known.Contains(c)).OrderBy(c => c, StringComparer.Ordinal).ToList();
            var missing = known.Where(c => !have.Contains(c)).OrderBy(c => c, StringComparer.Ordinal).ToList();
            if (unknown.Count == 0 && missing.Count == 0) return null;
            var parts = new List<string>();
            if (unknown.Count > 0) parts.Add("columns this version does not know: " + string.Join(", ", unknown.Take(8)));
            if (missing.Count > 0) parts.Add("columns missing: " + string.Join(", ", missing.Take(8)));
            return "dbo.Accounts is not the table the study found (" + string.Join("; ", parts) + ")";
        }

        static string B(string c) { return "[" + c + "]"; }

        /// <summary>
        /// The one INSERT: a row built from the card's parameters, NULL / 0 for the cleared columns and the template's own values for the
        /// copied ones (INSERT … SELECT … FROM dbo.Accounts t WHERE t.ID = @template). Column names come only from the lists above.
        /// </summary>
        public static string InsertSql()
        {
            var cols = new List<string>();
            var vals = new List<string>();
            Action<string, string> add = (c, v) => { cols.Add(B(c)); vals.Add(v); };
            add("AccountKey", "@key");
            add("FullName", "@name");
            add("SortGroup", "100");
            add("Address", "@address");
            add("City", "@city");
            add("Phone", "@phone");
            add("EMail", "@email");
            add("TaxFileNum", "@tax");
            add("CreditTermsCode", "1");
            add("Computerized", "1");
            add("BDate", "cast(cast(getdate() as date) as datetime)");
            foreach (var c in ClearNull) add(c, "NULL");
            foreach (var c in ClearZero) add(c, "0");
            foreach (var c in Copy) add(c, "t." + B(c));
            return "insert into dbo.Accounts (" + string.Join(", ", cols) + ") select " + string.Join(", ", vals) +
                " from dbo.Accounts t where t.[ID] = @template";
        }
    }

    /// <summary>The steps against SQL Server, all inside the one transaction the writer opened; the tests give a stand-in.</summary>
    public interface IAccountDb : IDisposable
    {
        IList<string> Columns();
        int NameCodePage();
        bool MayInsert();
        bool KeyTaken(string key);
        /// <summary>the newest customer account (sort group 100-199) with this tax id (12 digits, leading zeros), or null</summary>
        string KeyByTax(string tax12);
        /// <summary>the newest customer account (sort group 100-199) with exactly this name (spaces around it ignored), or null</summary>
        string KeyByName(string name);
        /// <summary>the newest account in sort group 100: its ID and key, or null when there is none</summary>
        Tuple<int, string> Template();
        int Insert(AccountCard card, int templateId);
        /// <summary>the rows with this key now: (ID, FullName)</summary>
        IList<Tuple<int, string>> ByKey(string key);
        void Commit();
    }

    public static class AccountWriter
    {
        /// <summary>
        /// One account, start to end. The answer is one JSON object: outcome opened (id, key, template), exists (key, by tax | name: nothing
        /// written), taken (the key is someone else's: nothing written, the site gives the next one) or refused / failed (why). Every way
        /// out but "opened" leaves the transaction to roll back.
        /// </summary>
        public static string Open(AccountCard card, Func<IAccountDb> open)
        {
            var why = card.Check();
            if (why != null) return Answer("refused", card.Key, why);
            using (var db = open())
            {
                why = AccountColumns.Compare(db.Columns());
                if (why != null) return Answer("refused", card.Key, why);
                if (db.NameCodePage() != 1255) return Answer("refused", card.Key, "the name column is not Hebrew (code page 1255)");
                if (!db.MayInsert()) return Answer("refused", card.Key, "this Windows account may not add rows to dbo.Accounts");
                var tax12 = AccountCard.Tax12(card.TaxId);
                if (tax12 != "")
                {
                    var byTax = db.KeyByTax(tax12);
                    if (byTax != null) return "{\"outcome\":\"exists\",\"key\":" + Json.Quote(byTax) + ",\"by\":\"tax\"}";
                }
                var byName = db.KeyByName(card.Name.Trim());
                if (byName != null) return "{\"outcome\":\"exists\",\"key\":" + Json.Quote(byName) + ",\"by\":\"name\"}";
                if (db.KeyTaken(card.Key)) return Answer("taken", card.Key, "the key is taken in Hashavshevet");
                var t = db.Template();
                if (t == null) return Answer("refused", card.Key, "no customer account in sort group 100 to copy the settings from");
                var n = db.Insert(card, t.Item1);
                if (n != 1) return Answer("failed", card.Key, "the insert added " + n.ToString(CultureInfo.InvariantCulture) + " rows");
                var back = db.ByKey(card.Key);
                if (back.Count != 1 || (back[0].Item2 ?? "").Trim() != card.Name.Trim())
                    return Answer("failed", card.Key, "the row read back is not the one written (" + back.Count.ToString(CultureInfo.InvariantCulture) + " rows)");
                db.Commit();
                return "{\"outcome\":\"opened\",\"key\":" + Json.Quote(card.Key) + ",\"id\":" + back[0].Item1.ToString(CultureInfo.InvariantCulture) +
                    ",\"template\":" + Json.Quote(t.Item2) + "}";
            }
        }

        static string Answer(string outcome, string key, string why)
        {
            return "{\"outcome\":" + Json.Quote(outcome) + ",\"key\":" + Json.Quote(key ?? "") + ",\"why\":" + Json.Quote(why) + "}";
        }
    }

    /// <summary>
    /// The real steps: SqlClient, a connection of its own (not the read-only one: ApplicationIntent ReadWrite, this service's Windows
    /// account, which runs Hashavshevet's own tasks), one SERIALIZABLE transaction; disposed without Commit = rolled back.
    /// </summary>
    public sealed class SqlAccountDb : IAccountDb
    {
        readonly SqlConnection cn;
        readonly SqlTransaction tx;
        bool done;

        public SqlAccountDb(string connectionString)
        {
            cn = new SqlConnection(connectionString);
            cn.Open();
            tx = cn.BeginTransaction(IsolationLevel.Serializable);
        }

        /// <summary>
        /// The writer's connection: the server and company the setup wrote (erp.json), this service's own Windows login (never the read
        /// login goldflow_read, which may not insert), read-write, 8 s to connect.
        /// </summary>
        public static string ConnectionString(string server, string database)
        {
            return new SqlConnectionStringBuilder
            {
                DataSource = string.IsNullOrWhiteSpace(server) ? ErpSqlConnection.DefaultServer : server,
                InitialCatalog = string.IsNullOrWhiteSpace(database) ? ErpSqlConnection.DefaultDatabase : database,
                ConnectTimeout = 8,
                IntegratedSecurity = true,
                ApplicationName = "GOLD FLOW Server erp-hashavshevet (customer accounts)",
                Pooling = false,
            }.ConnectionString;
        }

        SqlCommand Cmd(string sql)
        {
            var c = cn.CreateCommand();
            c.Transaction = tx;
            c.CommandText = sql;
            c.CommandTimeout = 30;
            return c;
        }

        static void Text(SqlCommand c, string name, string value, int width)
        {
            c.Parameters.Add(name, SqlDbType.NVarChar, width).Value = string.IsNullOrEmpty(value) ? (object)DBNull.Value : value;
        }

        public IList<string> Columns()
        {
            var list = new List<string>();
            using (var c = Cmd("select c.name from sys.columns c where c.object_id = object_id(N'dbo.Accounts')"))
            using (var r = c.ExecuteReader()) while (r.Read()) list.Add(r.GetString(0));
            return list;
        }

        public int NameCodePage()
        {
            using (var c = Cmd("select convert(int, collationproperty(c.collation_name, 'CodePage')) from sys.columns c where c.object_id = object_id(N'dbo.Accounts') and c.name = N'FullName'"))
            {
                var v = c.ExecuteScalar();
                return v == null || v is DBNull ? 0 : Convert.ToInt32(v, CultureInfo.InvariantCulture);
            }
        }

        public bool MayInsert()
        {
            using (var c = Cmd("select has_perms_by_name(N'dbo.Accounts', N'OBJECT', N'INSERT')"))
            {
                var v = c.ExecuteScalar();
                return v != null && !(v is DBNull) && Convert.ToInt32(v, CultureInfo.InvariantCulture) == 1;
            }
        }

        public bool KeyTaken(string key)
        {
            using (var c = Cmd("select count(*) from dbo.Accounts with (updlock, holdlock) where AccountKey = @key"))
            {
                Text(c, "@key", key, 15);
                return Convert.ToInt32(c.ExecuteScalar(), CultureInfo.InvariantCulture) > 0;
            }
        }

        string OneKey(SqlCommand c)
        {
            var v = c.ExecuteScalar();
            return v == null || v is DBNull ? null : Convert.ToString(v, CultureInfo.InvariantCulture).Trim();
        }

        public string KeyByTax(string tax12)
        {
            using (var c = Cmd("select top 1 AccountKey from dbo.Accounts with (holdlock) where SortGroup between 100 and 199 and " +
                "right(replicate('0', 12) + replace(replace(replace(replace(isnull(TaxFileNum, ''), '-', ''), ' ', ''), '/', ''), '.', ''), 12) = @tax order by ID desc"))
            {
                Text(c, "@tax", tax12, 12);
                return OneKey(c);
            }
        }

        public string KeyByName(string name)
        {
            using (var c = Cmd("select top 1 AccountKey from dbo.Accounts with (holdlock) where SortGroup between 100 and 199 and ltrim(rtrim(FullName)) = @name order by ID desc"))
            {
                Text(c, "@name", name, 50);
                return OneKey(c);
            }
        }

        public Tuple<int, string> Template()
        {
            using (var c = Cmd("select top 1 ID, AccountKey from dbo.Accounts where SortGroup = 100 order by ID desc"))
            using (var r = c.ExecuteReader())
                return r.Read() ? Tuple.Create(r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)) : null;
        }

        public int Insert(AccountCard card, int templateId)
        {
            using (var c = Cmd(AccountColumns.InsertSql()))
            {
                Text(c, "@key", card.Key, 15);
                Text(c, "@name", card.Name, 50);
                Text(c, "@address", card.Address, 50);
                Text(c, "@city", card.City, 20);
                Text(c, "@phone", card.Phone, 30);
                Text(c, "@email", card.Email, 250);
                Text(c, "@tax", card.TaxId, 20);
                c.Parameters.Add("@template", SqlDbType.Int).Value = templateId;
                return c.ExecuteNonQuery();
            }
        }

        public IList<Tuple<int, string>> ByKey(string key)
        {
            var list = new List<Tuple<int, string>>();
            using (var c = Cmd("select ID, FullName from dbo.Accounts where AccountKey = @key"))
            {
                Text(c, "@key", key, 15);
                using (var r = c.ExecuteReader()) while (r.Read()) list.Add(Tuple.Create(r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
            }
            return list;
        }

        public void Commit()
        {
            tx.Commit();
            done = true;
        }

        public void Dispose()
        {
            if (!done) { try { tx.Rollback(); } catch (Exception) { } }
            try { tx.Dispose(); } catch (Exception) { }
            try { cn.Dispose(); } catch (Exception) { }
        }
    }
}
