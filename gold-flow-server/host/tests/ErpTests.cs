using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.RegularExpressions;
using System.Threading;
using GoldFlow.Server.Erp;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// Stage 13, the Hashavshevet connector's service and its read-only discovery (docs/specs/gold-flow-server.md §2, §4). The rules run
    /// anywhere (mono too); the service, the account right and the pipe run on the Windows CI job (Windows).
    /// </summary>
    public static class ErpTests
    {
        /// <summary>a stand-in for SQL Server: one made-up row, or an error that quotes a value</summary>
        sealed class FakeRunner : ISqlRunner
        {
            readonly List<string> ran;
            public bool Fail;
            public FakeRunner(List<string> ran) { this.ran = ran; }
            public string Who { get { return "fake"; } }
            public string Run(string sql, IList<SqlParam> ps)
            {
                if (Fail) throw new InvalidOperationException("boom with a value 11001");
                ran.Add(sql);
                return "[{\"name\":\"לקוח בדיקה\"}]";
            }
        }

        /// <summary>dbo.Accounts as a list: the study's 138 columns, a few customers, and what each step was asked</summary>
        sealed class FakeAccounts : IAccountDb
        {
            public static readonly string[] StudyColumns = ("ID AccountKey FullName SortGroup Address City Zip Country Phone Fax BalanceCode Balance CreditTermsCode TFtalDiscount " +
                "VatExampt DiscountCode Filter WorF Details DatF1 DatF2 SuF1 SuF2 SuF3 SuF4 AvgLatePay MaxCredit MaxCreditCurrency MaxObligo MaxObligoCurrency " +
                "CustomerNote AssignKey Agent DeductionPrc DeductionValid BankCode BranchCode BankAccount TaxFileNum Sales SalesCurrency Purchase PurchaseCurrency " +
                "Obligo SpecialItemBalance MainAccount FixedOrderCost VisitPeriod AverageSupplyPeriod SDSupplyPeriod Dumi BalanceName MainAccountName Protected " +
                "CostCode DifferAcc MatchCurr MatchCurrFlag EMail Masav AccPass Delivery DeductFile DocCurr AccEDI ExFile varietyID Pre PreDate AccCutFlag SbCardNo " +
                "SbMon SbYear SbID Sb4digits SbCvv SbPhone SbType SbPays SPhone WebSite TaxRepCode PrtTo PointsQunt RntSplitCode RntQuant DistLine obligoDelivery " +
                "obligolaybuy Distdoc CustomerID1 CustomerID2 KupaPhone1 KupaPhone2 DeductValidFor MivzakFlag Computerized BDate LetMasavMail RoundType " +
                "BooksPermission DeductType PartnersType Name1000 ExPic BankRecCurr BankRecFlag MarketNetKey MailReceipt MasavEmail SbMasofID SbstrToken SbCreditSW " +
                "BUseFID Voucher VoucherValid BlockAccProgFlag BlockAccDays BlockAccSum BlockJTransId BlockTransDate BlockTransOpenSum HProtect ExtDate1 ExtDate2 " +
                "ExtText1 ExtText2 ExtFlag1 ExtFlag2 ExtFlag3 ExtFlag4 MailFormatID ShipRicuzMail MailFormatIDMasav TaxFileNumEntity BooksPermissionDate TaxAllow b2bflag").Split(' ');

            public List<string> Cols = StudyColumns.ToList();
            public int CodePage = 1255;
            public bool Insert_ = true;
            public int InsertRows = 1;
            /// <summary>(ID, key, name, sort, tax)</summary>
            public List<Tuple<int, string, string, int, string>> Rows = new List<Tuple<int, string, string, int, string>>
            {
                Tuple.Create(900, "12236", "לקוח אחרון", 100, "514000001"),
                Tuple.Create(901, "20216", "לקוח לא ובניו (1990) בע\"מ", 200, "519000012"),
                Tuple.Create(902, "16000", "ישן", 100, ""),
            };
            public readonly List<string> Steps = new List<string>();
            public bool Committed, Disposed;

            public IList<string> Columns() { Steps.Add("columns"); return Cols; }
            public int NameCodePage() { return CodePage; }
            public bool MayInsert() { return Insert_; }
            public bool KeyTaken(string key) { Steps.Add("taken"); return Rows.Any(r => r.Item2 == key); }
            public string KeyByTax(string tax12)
            {
                Steps.Add("tax");
                var r = Rows.Where(x => x.Item4 >= 100 && x.Item4 <= 199 && AccountCard.Tax12(x.Item5) == tax12).OrderByDescending(x => x.Item1).FirstOrDefault();
                return r == null ? null : r.Item2;
            }
            public string KeyByName(string name)
            {
                Steps.Add("name");
                var r = Rows.Where(x => x.Item4 >= 100 && x.Item4 <= 199 && x.Item3.Trim() == name).OrderByDescending(x => x.Item1).FirstOrDefault();
                return r == null ? null : r.Item2;
            }
            public Tuple<int, string> Template()
            {
                var r = Rows.Where(x => x.Item4 == 100).OrderByDescending(x => x.Item1).FirstOrDefault();
                return r == null ? null : Tuple.Create(r.Item1, r.Item2);
            }
            public int Insert(AccountCard card, int templateId)
            {
                Steps.Add("insert from " + templateId);
                for (var i = 0; i < InsertRows; i++) Rows.Add(Tuple.Create(1000 + i, card.Key, card.Name, 100, card.TaxId));
                return InsertRows;
            }
            public IList<Tuple<int, string>> ByKey(string key) { return Rows.Where(r => r.Item2 == key).Select(r => Tuple.Create(r.Item1, r.Item3)).ToList(); }
            public void Commit() { Committed = true; }
            public void Dispose() { Disposed = true; }
        }

        static AccountCard Albert(string key = "12237")
        {
            return new AccountCard { Key = key, Name = "לקוח לא ובניו (1990) בע\"מ", Address = "הרצל 1", City = "חולון", Phone = "03-5555555", Email = "", TaxId = "519000012" };
        }

        /// <summary>a registry and a Service Control Manager as plain dictionaries</summary>
        sealed class FakeSource : IErpSource
        {
            public readonly Dictionary<string, List<string>> Keys = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            public readonly Dictionary<string, Dictionary<string, string>> Values = new Dictionary<string, Dictionary<string, string>>(StringComparer.OrdinalIgnoreCase);
            public readonly Dictionary<string, string> Services = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            public readonly Dictionary<string, ErpFile> Files = new Dictionary<string, ErpFile>(StringComparer.OrdinalIgnoreCase);
            public readonly List<string> Asked = new List<string>();

            static string K(string path, bool wow) { return (wow ? "32:" : "64:") + path; }
            public void Key(string path, bool wow, params string[] subs) { Keys[K(path, wow)] = subs.ToList(); }
            public void Val(string path, bool wow, string name, string value)
            {
                Dictionary<string, string> d;
                if (!Values.TryGetValue(K(path, wow), out d)) Values[K(path, wow)] = d = new Dictionary<string, string>();
                d[name] = value;
            }

            public IList<string> SubKeys(string path, bool wow64) { List<string> l; return Keys.TryGetValue(K(path, wow64), out l) ? l : new List<string>(); }
            public IList<string> ValueNames(string path, bool wow64) { Dictionary<string, string> d; return Values.TryGetValue(K(path, wow64), out d) ? d.Keys.ToList() : new List<string>(); }
            public string Value(string path, string name, bool wow64)
            {
                Asked.Add(path + "|" + name);
                Dictionary<string, string> d;
                string v;
                return Values.TryGetValue(K(path, wow64), out d) && d.TryGetValue(name, out v) ? v : null;
            }
            public string ServiceState(string name) { string s; return Services.TryGetValue(name, out s) ? s : null; }
            public ErpFile FileInfo(string path) { ErpFile f; return Files.TryGetValue(path, out f) ? f : null; }
        }

        /// <summary>MAIN SERVER as the read-only check of 23.11 found it (names only; no real account, password or company data)</summary>
        static FakeSource MainServer(string sqlState = "Running")
        {
            var s = new FakeSource();
            s.Key("SOFTWARE", true, "Wizsoft", "Microsoft");
            s.Key(@"SOFTWARE\Wizsoft", true, "Hashavshevet");
            s.Val(@"SOFTWARE\Wizsoft", true, "InstallDir", @"C:\Hash7");
            s.Val(@"SOFTWARE\Wizsoft", true, "LicenseKey", @"C:\should-never-be-read");
            s.Val(@"SOFTWARE\Wizsoft\Hashavshevet", true, "DataPath", "\"C:\\hash\\\"");
            s.Val(@"SOFTWARE\Wizsoft\Hashavshevet", true, "DbPassword", @"C:\never");
            s.Val(@"SOFTWARE\Wizsoft\Hashavshevet", true, "Company", "OT2016");
            const string un = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
            s.Key(un, true, "{HASH}", "{OTHER}", "{SQL}");
            s.Val(un + @"\{HASH}", true, "DisplayName", "חשבשבת");
            s.Val(un + @"\{HASH}", true, "DisplayVersion", "2.0.25.4");
            s.Val(un + @"\{HASH}", true, "Publisher", "Wizsoft");
            s.Val(un + @"\{HASH}", true, "InstallLocation", @"C:\Hash7\");
            s.Val(un + @"\{OTHER}", true, "DisplayName", "7-Zip");
            s.Val(un + @"\{SQL}", true, "DisplayName", "Microsoft SQL Server 2014");
            s.Val(@"SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL", false, "ACME", "MSSQL12.ACME");
            s.Services["MSSQL$ACME"] = sqlState;
            s.Files[@"C:\Hash7\Has.exe"] = new ErpFile { Path = @"C:\Hash7\Has.exe", Size = 4096, Modified = "2026-11-23T15:30:15", Version = "2.0.25.4" };
            return s;
        }

        static MachineFacts Facts(ErpFacts erp)
        {
            var f = new MachineFacts { Printers = 1, Erp = erp };
            f.Drives.Add(new DriveFact { Root = @"D:\", Fixed = true, FreeBytes = 200 * MachineFacts.Gb });
            return f;
        }

        static SecureString Secure(string s)
        {
            var x = new SecureString();
            foreach (var c in s) x.AppendChar(c);
            return x;
        }

        static string Plain(SecureString s)
        {
            var p = System.Runtime.InteropServices.Marshal.SecureStringToGlobalAllocUnicode(s);
            try { return System.Runtime.InteropServices.Marshal.PtrToStringUni(p); }
            finally { System.Runtime.InteropServices.Marshal.ZeroFreeGlobalAllocUnicode(p); }
        }

        /// <summary>the setup's Windows calls, recorded; the password is seen only where it is handed over</summary>
        sealed class FakeMachine : IErpMachine
        {
            public readonly List<string> Calls = new List<string>();
            public readonly Dictionary<string, string> Written = new Dictionary<string, string>();
            public string PasswordToScm, PasswordToAccount, Start;
            public bool Exists;
            public void CreateOrReset(string name, SecureString password) { Calls.Add("account " + name); PasswordToAccount = Plain(password); }
            public SecurityIdentifier Sid(string account) { Calls.Add("sid " + account); return new SecurityIdentifier("S-1-5-21-1-2-3-1001"); }
            public bool? IsAdministrator(SecurityIdentifier sid) { return false; }
            public void GrantLogonAsService(SecurityIdentifier sid) { Calls.Add("logon-right " + sid.Value); }
            public void RootDacl(string root, SecurityIdentifier sid) { Calls.Add("dacl " + sid.Value); }
            public void WriteConfig(string file, string text) { Calls.Add("config " + Path.GetFileName(file)); Written[file] = text; }
            public void InstallService(string binaryPath, string account, SecureString password) { Calls.Add("service " + account + " " + binaryPath); PasswordToScm = password == null ? null : Plain(password); }
            public string StartService() { Calls.Add("start"); return Start; }
            public bool DisableService() { Calls.Add("disable"); return true; }
            public bool ServiceExists() { return Exists; }
        }

        static HostOptions Options()
        {
            var t = PortableTests.Temp();
            return HostOptions.Parse(new[] { "--data-dir", Path.Combine(t, "data"), "--erp-dir", Path.Combine(t, "erp") }, Path.Combine(t, "prog"));
        }

        public static void All(Runner r)
        {
            T.Lang = "en";

            r.Run("erp probe: Wizsoft keys and the folders they name, Hashavshevet's uninstall entry, the main program, SQL instances and their service", () =>
            {
                var f = ErpProbe.Read(MainServer());
                Assert.True(f.Installed, "installed");
                Assert.True(f.SqlRunning, "SQL running");
                Assert.Equal(@"HKLM\SOFTWARE\WOW6432Node\Wizsoft,HKLM\SOFTWARE\WOW6432Node\Wizsoft\Hashavshevet", string.Join(",", f.RegistryKeys), "keys");
                Assert.Equal(@"InstallDir=C:\Hash7;DataPath=C:\hash\", string.Join(";", f.RegistryPaths.Select(kv => kv.Key + "=" + kv.Value)), "only paths, never a value named like a secret, never a value that is not a path");
                Assert.Equal("חשבשבת 2.0.25.4", string.Join(",", f.Products.Select(p => p.Name + " " + p.Version)), "only Hashavshevet's entry");
                Assert.Equal(@"C:\Hash7\Has.exe 2.0.25.4", f.MainExe.Path + " " + f.MainExe.Version, "the main program");
                Assert.Equal("ACME MSSQL$ACME Running", string.Join(",", f.SqlInstances.Select(i => i.Name + " " + i.Service + " " + i.State)), "the instance and its service");
                Assert.Equal(@"C:\Hash7,C:\hash,C:\wizsoft", string.Join(",", f.Roots()), "the folders to look at, once each, the known roots last");
            });

            r.Run("erp probe: a value named like a password or a key is never even asked for, and none reaches the JSON", () =>
            {
                var s = MainServer();
                var f = ErpProbe.Read(s);
                Assert.True(!s.Asked.Any(a => a.EndsWith("|DbPassword") || a.EndsWith("|LicenseKey")), "not read: " + string.Join(", ", s.Asked));
                var json = f.ToJson();
                Assert.True(!json.Contains("never"), "no secret value in " + json);
                var o = Json.ParseObject(json);
                Assert.Equal(true, (bool)o["installed"], "installed in the JSON");
                Assert.Equal(3, Json.Strings(o, "roots").Count, "roots in the JSON");
            });

            r.Run("erp probe: nothing installed, SQL stopped, a registry that throws: an honest answer, never a crash", () =>
            {
                var none = ErpProbe.Read(new FakeSource());
                Assert.True(!none.Installed && !none.SqlRunning, "nothing");
                Assert.Equal(@"C:\Hash7,C:\wizsoft,C:\hash", string.Join(",", none.Roots()), "still the known roots");
                Assert.True(!ErpProbe.Read(MainServer("Stopped")).SqlRunning, "stopped");
                var broken = ErpProbe.Read(new ThrowingSource());
                Assert.True(broken.Errors.Count >= 3, "each part says what failed: " + string.Join("; ", broken.Errors));
            });

            r.Run("roles page: מחבר חשבשבת is offered on a plant computer; red without Hashavshevet or with its SQL stopped; never pre-ticked", () =>
            {
                var role = Catalog.Role("erp");
                Assert.True(role.Available, "in this version");
                Assert.Equal("req.erpMissing", string.Join(",", RolePlan.Unmet(role, "plant", Facts(ErpProbe.Read(new FakeSource())))), "not installed");
                Assert.Equal("req.erpMissing", string.Join(",", RolePlan.Unmet(role, "plant", Facts(null))), "could not be read");
                Assert.Equal("req.erpSql", string.Join(",", RolePlan.Unmet(role, "plant", Facts(ErpProbe.Read(MainServer("Stopped"))))), "SQL stopped");
                Assert.Equal("", string.Join(",", RolePlan.Unmet(role, "plant", Facts(ErpProbe.Read(MainServer())))), "met");
                Assert.Contains("req.plantCodeOnly", string.Join(",", RolePlan.Unmet(role, "supplier", Facts(ErpProbe.Read(MainServer())))), "never at a supplier");
                foreach (var p in new[] { "gold-server", "main-server", "print-only", "customer-default" })
                    Assert.True(!RolePlan.PreTicked(p, "plant", Facts(ErpProbe.Read(MainServer()))).Contains("erp"), "never pre-ticked by " + p);
                Assert.Equal("erp-hashavshevet", string.Join(",", RolePlan.Modules(new[] { "erp" }, "plant")), "its one module");
                Assert.Equal("", string.Join(",", RolePlan.Modules(new[] { "erp" }, "supplier")), "a supplier never gets it");
            });

            r.Run("erp account: an existing account by default (the owner 7.12), its name and password checked; a new goldflow-erp needs none", () =>
            {
                Assert.Equal(ErpChoice.Existing, new ErpChoice().Account, "the default");
                Func<string, string, string> check = (user, pw) => ErpAccount.Check(new ErpChoice { User = user, Password = pw == null ? null : Secure(pw) });
                Assert.Null(check(@".\hash-tasks", "pw"), "a local account");
                Assert.Null(check(@"PLANT\hash-tasks", "pw"), "a domain account");
                Assert.Null(check("user2@example.com", "pw"), "a UPN");
                Assert.Null(check(@".\Administrator", "pw"), "the local Administrator, which runs the Hashavshevet tasks at Gold Letter (the owner 14.12, MAIN SERVER)");
                Assert.Null(check("Administrator", "pw"), "the same, typed bare");
                Assert.Equal(@".\hash-tasks", ErpAccount.Normalize(" hash-tasks "), "a bare name is this computer's");
                Assert.Equal("erp.userMissing", check("  ", "pw"), "no name");
                Assert.Equal("erp.passwordMissing", check(@".\hash-tasks", null), "no password");
                Assert.Equal("erp.passwordMissing", check(@".\hash-tasks", ""), "an empty password");
                foreach (var u in new[] { "SYSTEM", @"NT AUTHORITY\SYSTEM", @"NT AUTHORITY\LocalService", "LocalService", @".\Guest", @"NT SERVICE\GoldFlowServer", "Network Service" })
                    Assert.Equal("erp.userBuiltIn", check(u, "pw"), u);
                foreach (var u in new[] { @"a\b\c", "a@b@c", @".\a:b", @".\" })
                    Assert.Equal("erp.userFormat", check(u, "pw"), u);
                Assert.Null(ErpAccount.Check(new ErpChoice { Account = ErpChoice.New }), "new: nothing to type");
                Assert.Equal(@".\goldflow-erp", ErpAccount.AccountName(new ErpChoice { Account = ErpChoice.New, User = "ignored" }), "the new account's name");
                Assert.Equal("erp.accountMode", ErpAccount.Check(new ErpChoice { Account = "system" }), "only the two choices");
                Assert.Equal("erp.interfaceDir", ErpAccount.Check(new ErpChoice { Account = ErpChoice.New, InterfaceDir = "rep" }), "a full path");
            });

            r.Run("erp account: the new account's password is 32 random characters with every kind, and never the same twice", () =>
            {
                var a = Plain(ErpAccount.NewPassword());
                var b = Plain(ErpAccount.NewPassword());
                Assert.Equal(32, a.Length, "length");
                Assert.True(a != b, "random");
                Assert.True(Regex.IsMatch(a, "[A-Z]") && Regex.IsMatch(a, "[a-z]") && Regex.IsMatch(a, "[0-9]") && Regex.IsMatch(a, @"[^A-Za-z0-9]"), "complex: " + a.Length);
            });

            r.Run("erp setup: the account's right, its own root and DACL, its config without the password, the service with it, then started", () =>
            {
                var o = Options();
                var m = new FakeMachine();
                var c = new SetupChoice { Roles = new List<string> { "erp", "main" }, Erp = new ErpChoice { User = @"PLANT\hash-tasks", Password = Secure("Pa55-word!") } };
                var lines = new List<string>();
                var problems = ErpSetup.Apply(c, o, m, lines.Add);
                Assert.Equal("", string.Join(",", problems), "no problem");
                Assert.Equal(@"sid PLANT\hash-tasks|logon-right S-1-5-21-1-2-3-1001|dacl S-1-5-21-1-2-3-1001|config erp.json|service PLANT\hash-tasks " + ErpSetup.BinaryPath(o) + "|start", string.Join("|", m.Calls), "the order");
                Assert.Equal("Pa55-word!", m.PasswordToScm, "the password goes to the Service Control Manager");
                var cfg = m.Written.Values.Single();
                Assert.True(!cfg.Contains("Pa55"), "and nowhere else: " + cfg);
                Assert.Contains("\"account\": \"PLANT\\\\hash-tasks\"", cfg, "the account's name is kept");
                Assert.Contains("\"interfaceDir\": \"C:\\\\hash\\\\rep\\\\goldflow\"", cfg, "the interface folder");
                Assert.True(!lines.Any(l => l.Contains("Pa55")), "nor in what the setup shows");
                Assert.Null(c.Erp.Password, "the setup lets go of it");
                Assert.Contains("erp-service", ErpSetup.BinaryPath(o), "the service runs the erp-service command");
                Assert.Contains("--erp-dir", ErpSetup.BinaryPath(o), "with the root it was given");
            });

            r.Run("erp setup: a new goldflow-erp gets a password nobody types, given to the account and to the service, and to nothing else", () =>
            {
                var o = Options();
                var m = new FakeMachine();
                var c = new SetupChoice { Roles = new List<string> { "erp" }, Erp = new ErpChoice { Account = ErpChoice.New } };
                ErpSetup.Apply(c, o, m, _ => { });
                Assert.Equal("account goldflow-erp", m.Calls[0], "made first");
                Assert.Equal(32, m.PasswordToScm.Length, "a generated password");
                Assert.Equal(m.PasswordToAccount, m.PasswordToScm, "the same one, to the account and to the service");
                Assert.True(!m.Written.Values.Single().Contains(m.PasswordToScm), "not in the config");
            });

            r.Run("erp setup: a wrong choice changes nothing; a logon failure is said; unticked, the service is stopped and disabled, never deleted", () =>
            {
                var o = Options();
                var m = new FakeMachine();
                var problems = ErpSetup.Apply(new SetupChoice { Roles = new List<string> { "erp" }, Erp = new ErpChoice { User = "SYSTEM" } }, o, m, _ => { });
                Assert.Equal("erp.userBuiltIn", string.Join(",", problems), "refused");
                Assert.Equal(0, m.Calls.Count, "nothing done");
                m = new FakeMachine { Start = "erp.logonFailed" };
                problems = ErpSetup.Apply(new SetupChoice { Roles = new List<string> { "erp" }, Erp = new ErpChoice { User = @".\hash-tasks", Password = Secure("x") } }, o, m, _ => { });
                Assert.Equal("erp.logonFailed", string.Join(",", problems), "said");
                m = new FakeMachine { Exists = true };
                ErpSetup.Apply(new SetupChoice { Roles = new List<string> { "main" } }, o, m, _ => { });
                Assert.Equal("disable", string.Join(",", m.Calls), "only turned off");
                m = new FakeMachine { Exists = false };
                ErpSetup.Apply(new SetupChoice { Roles = new List<string> { "main" } }, o, m, _ => { });
                Assert.Equal(0, m.Calls.Count, "no service: nothing to do");
                Assert.Contains("erp.passwordMissing", string.Join(",", SetupRun.Check(new SetupChoice { Roles = new List<string> { "erp" }, Erp = new ErpChoice { User = @".\x" } }, "plant", Facts(ErpProbe.Read(MainServer())), o)), "the setup's own check says it too");
            });

            r.Run("erp core config: the one module, its part and its settings, the Windows facts inside; and the root is its own", () =>
            {
                var cfg = Json.ParseObject(ErpConfig.CoreJson(ErpProbe.Read(MainServer()), null, k => k == "ProgramData" ? @"C:\ProgramData" : null));
                Assert.Equal("erp", string.Join(",", Json.Strings(cfg, "roles")), "roles");
                Assert.Equal("erp-hashavshevet", string.Join(",", Json.Strings(cfg, "modules")), "only the ERP module");
                var s = Json.Obj(Json.Obj(cfg, "settings"), "erp-hashavshevet");
                Assert.Equal("discovery,queries", string.Join(",", Json.Strings(s, "parts")), "the parts of this version (stage 13, stage 14)");
                Assert.Equal("watch", Json.Str(Json.Obj(s, "queries"), "mode"), "the queries in watch mode only: the old script answers");
                Assert.Equal(@"C:\hash\rep\goldflow", Json.Str(s, "interfaceDir"), "the interface folder");
                Assert.Equal(@"C:\ProgramData\GoldFlow\gold-flow-import.bat", Json.Str(s, "importFile"), "the import file (only its path, size and date)");
                Assert.Equal("ACME", Json.Str((Dictionary<string, object>)((List<object>)Json.Obj(s, "facts")["sql"])[0], "name"), "the facts");
                Assert.Equal(Path.Combine(@"C:\ProgramData", "GOLD FLOW Server ERP"), HostOptions.DefaultErpDir(k => k == "ProgramData" ? @"C:\ProgramData" : null), "the ERP root");
                var refused = false;
                try { HostOptions.Parse(new[] { "--data-dir", "/tmp/gfx", "--erp-dir", "/tmp/gfx/erp" }, "/opt/gf"); }
                catch (ArgumentException) { refused = true; }
                Assert.True(refused, "not inside the main service's root (its DACL grants LocalService; the ERP account must have no right there)");
                refused = false;
                try { HostOptions.Parse(new[] { "setup", "--erp-password", "x" }, "/opt/gf"); }
                catch (ArgumentException e) { refused = e.Message.Contains("stdin"); }
                Assert.True(refused, "a password on the command line is refused");
            });

            r.Run("erp pipe: ping, state, log-tail and the site token only; anything else (run, sql, a file) is refused and counted", () =>
            {
                var seen = new List<string>();
                var tokens = new List<string>();
                var h = new ErpPipeHandler(() => "{\"t\":\"state\"}", () => "line \"x\"", seen.Add, tokens.Add);
                Assert.Equal("{\"pong\":true}", h.Handle("ping"), "ping");
                Assert.Equal("{\"t\":\"state\"}", h.Handle(" state "), "state");
                Assert.Equal("line \"x\"", Json.Str(Json.ParseObject(h.Handle("log-tail")), "tail"), "the tail, as JSON");
                foreach (var verb in new[] { "run C:\\x.bat", "sql select 1", "read C:\\hash\\a", "cutover erp live", "" })
                    Assert.Contains("unknown verb", h.Handle(verb), verb);
                Assert.Equal(5, seen.Count, "each refusal reported");
                var token = "gfs_" + new string('A', 180) + "." + new string('b', 43);
                Assert.Equal("{\"ok\":true}", h.Handle("site-token " + token), "a token is kept");
                Assert.Equal(token, tokens.Single(), "and handed on as it is");
                Assert.True(("site-token " + token).Length <= StatusPipe.MaxRequestChars, "the pipe reads a whole token line");
                foreach (var bad in new[] { "site-token", "site-token nhs_" + new string('0', 48), "site-token gfs_short.x", "site-token " + token + " select 1" })
                    Assert.Contains("not a token", h.Handle(bad), bad);
                Assert.Equal(1, tokens.Count, "a malformed one is not kept");
                Assert.False(seen.Any(x => x.Contains("AAAA") || x.Contains("nhs_")), "a refused token line never reaches the log");
                Assert.Equal("https://gold-mes.vercel.app", ErpRuntime.SiteOf(Json.ParseObject("{\"site\":\"https://gold-mes.vercel.app/\"}")), "the site from erp.json");
                Assert.Null(ErpRuntime.SiteOf(Json.ParseObject("{\"site\":\"http://gold-mes.vercel.app\"}")), "https only");
                Assert.Null(ErpRuntime.SiteOf(Json.ParseObject("{}")), "none written: no token is used");
                var line = Json.ParseObject(ErpRuntime.TokenLine(token, "https://x.example"));
                Assert.Equal("token", Json.Str(line, "t"), "the core's token line");
                Assert.Equal("https://x.example", Json.Str(line, "site"), "with the site of erp.json, not one from the pipe");
                var cfg = Json.ParseObject(ErpConfig.Json(@".\hash", false, @"C:\hash\rep\goldflow", @"C:\x.bat", DateTimeOffset.Now, "https://gold-mes.vercel.app"));
                Assert.Equal("https://gold-mes.vercel.app", Json.Str(cfg, "site"), "the setup writes the paired site in erp.json");
            });

            r.Run("erp sql guard: one SELECT or WITH; no second statement, comment or word that writes, runs or reaches outside", () =>
            {
                foreach (var ok in new[] {
                    "select 1 as v",
                    "  WITH x as (select 1 as a) select a from x",
                    "select DocumentID as id from DocumentsDef where DocName like N'%הזמנ%רכש%' or DocName like N'%הזמנ%ספק%'",
                    "select a.Status, isnull(DocCurr, '') from Accounts a where a.Name = 'drop; -- set' and x in ('', (nchar(1513)+char(34)+nchar(1495)))",
                    "select DateSet, UseCount, Updated from T",
                })
                    Assert.Null(SqlGuard.Check(ok), ok);
                foreach (var bad in new[] {
                    "", "update Stock set Status = 1", "delete from Stock", "exec xp_cmdshell 'dir'", "select 1; drop table Stock",
                    "select * into #t from Stock", "select 1 -- x", "select /* x */ 1", "select 1 waitfor delay '0:0:5'",
                    "with x as (select 1 as a) delete from Stock", "select * from openrowset('SQLNCLI', 'x', 'select 1')",
                    "select 'open", "select 1 declare @x int", "select 1 exec sp_who", " insert into Stock values (1)",
                    "select 1 set transaction isolation level serializable", "select 1 begin tran", "select 1 go",
                })
                    Assert.NotNull(SqlGuard.Check(bad), bad);
            });

            r.Run("erp sql params: an int or nvarchar(200) by name; anything else is refused", () =>
            {
                var ps = SqlParam.From(Json.ParseObject("{\"agent\":{\"t\":\"int\",\"v\":7},\"key\":{\"t\":\"str\",\"v\":\"11001\"},\"e\":{\"t\":\"str\",\"v\":null}}"));
                Assert.Equal(3, ps.Count, "three");
                Assert.True(ps[0].IsInt && ps[0].Int == 7, "agent is an int");
                Assert.True(!ps[1].IsInt && ps[1].Text == "11001", "key is text");
                Assert.Equal("", ps[2].Text, "null text is empty");
                foreach (var bad in new[] { "{\"a b\":{\"t\":\"int\",\"v\":1}}", "{\"x\":{\"t\":\"int\",\"v\":1.5}}", "{\"x\":{\"t\":\"int\",\"v\":\"1\"}}", "{\"x\":{\"t\":\"sql\",\"v\":\"1\"}}", "{\"x\":5}", "{\"x\":{\"t\":\"int\",\"v\":3000000000}}" })
                {
                    var refused = false;
                    try { SqlParam.From(Json.ParseObject(bad)); } catch (FormatException) { refused = true; }
                    Assert.True(refused, bad);
                }
            });

            r.Run("erp sql rows: as the old script turned them (null, a date as s, a decimal as a number, bytes as null), numbers written R", () =>
            {
                var t = new System.Data.DataTable();
                foreach (var c in new[] { "id", "name", "date", "total", "rate", "flag", "blob", "none", "big", "g" }) t.Columns.Add(c, typeof(object));
                t.Rows.Add(5, "לקוח \"א\"", new DateTime(2026, 11, 3, 14, 5, 9), 1234.5600m, 0.1 + 0.2, true, new byte[] { 1, 2 }, DBNull.Value, 12345678901L, new Guid("11111111-2222-3333-4444-555555555555"));
                var json = SqlRows.Write(t, 10);
                Assert.Equal("[{\"id\":5,\"name\":\"לקוח \\\"א\\\"\",\"date\":\"2026-11-03T14:05:09\",\"total\":1234.56,\"rate\":0.30000000000000004,\"flag\":true,\"blob\":null,\"none\":null,\"big\":12345678901,\"g\":\"11111111-2222-3333-4444-555555555555\"}]", json, "one row");
                Assert.Equal("[]", SqlRows.Write(new System.Data.DataTable(), 10), "no rows");
                var refused = false;
                t.Rows.Add(6, "x", DBNull.Value, 1m, 1.0, false, DBNull.Value, DBNull.Value, 1L, Guid.Empty);
                try { SqlRows.Write(t, 1); } catch (InvalidOperationException) { refused = true; }
                Assert.True(refused, "more rows than the cap is an error, not a cut answer");
            });

            r.Run("erp sql connection: the old script's goldflow_read login from its own file, else this account; read-only intent, 8 s", () =>
            {
                string who;
                Func<byte[], byte[]> fake = b => b;
                var pass = Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("p;w'd"));
                var cs = new System.Data.SqlClient.SqlConnectionStringBuilder(ErpSqlConnection.Build(null, null, "\uFEFF{\"sqlUser\":\"goldflow_read\",\"sqlPass\":\"" + pass + "\"}", fake, out who));
                Assert.Equal("sql:goldflow_read", who, "the SQL login");
                Assert.Equal(@"localhost\WIZSOFT", cs.DataSource, "the old default server");
                Assert.Equal("OT2016", cs.InitialCatalog, "the old default database");
                Assert.Equal("goldflow_read", cs.UserID, "user");
                Assert.Equal("p;w'd", cs.Password, "a password with ; stays one value");
                Assert.False(cs.IntegratedSecurity, "not the Windows login");
                Assert.Equal(System.Data.SqlClient.ApplicationIntent.ReadOnly, cs.ApplicationIntent, "read-only intent");
                Assert.Equal(8, cs.ConnectTimeout, "8 s to connect");
                cs = new System.Data.SqlClient.SqlConnectionStringBuilder(ErpSqlConnection.Build(@"srv\X", "DB2", null, fake, out who));
                Assert.Equal("windows", who, "no file: this service's account");
                Assert.True(cs.IntegratedSecurity, "integrated");
                Assert.Equal(@"srv\X", cs.DataSource, "erp.json's server");
                Assert.Equal(@"C:\ProgramData\GoldFlow\hash-query.json", ErpSqlConnection.QueryConfigFile(k => k == "ProgramData" ? @"C:\ProgramData" : null), "the old script's file, read only");
            });

            r.Run("erp sql bridge: only the module's lines, guarded, one answer per line; the log has no value, row or SQL text", () =>
            {
                var ran = new List<string>();
                var runner = new FakeRunner(ran);
                var dir = Path.Combine(Path.GetTempPath(), "gf-erp-sql-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                var log = new HostLog(dir);
                var b = new ErpSqlBridge(runner, _ => { }, log);
                var ok = Json.ParseObject(b.Handle("{\"t\":\"sql\",\"module\":\"erp-hashavshevet\",\"id\":\"q1\",\"sql\":\"select a.FullName as name from Accounts a where a.AccountKey = @key\",\"params\":{\"key\":{\"t\":\"str\",\"v\":\"SECRET-KEY-11001\"}}}"));
                Assert.Equal(true, ok["ok"], "ran");
                Assert.Equal("q1", Json.Str(ok, "id"), "its id");
                Assert.Equal("erp-hashavshevet", Json.Str(ok, "module"), "to the module");
                Assert.Equal("לקוח בדיקה", Json.Str((Dictionary<string, object>)((List<object>)ok["rows"])[0], "name"), "the rows");
                var bad = Json.ParseObject(b.Handle("{\"t\":\"sql\",\"module\":\"erp-hashavshevet\",\"id\":\"q2\",\"sql\":\"delete from Stock\",\"params\":{}}"));
                Assert.Equal(false, bad["ok"], "refused");
                Assert.Contains("refused by the host", Json.Str(bad, "error"), "said so");
                var other = Json.ParseObject(b.Handle("{\"t\":\"sql\",\"module\":\"whatsapp\",\"id\":\"q3\",\"sql\":\"select 1 as v\",\"params\":{}}"));
                Assert.Equal(false, other["ok"], "another module never reads");
                Assert.Null(b.Handle("not json"), "a broken line has no answer");
                runner.Fail = true;
                var failed = Json.ParseObject(b.Handle("{\"t\":\"sql\",\"module\":\"erp-hashavshevet\",\"id\":\"q4\",\"sql\":\"select 1 as v\",\"params\":{}}"));
                Assert.Equal(false, failed["ok"], "an SQL error is an answer");
                Assert.Equal(1, ran.Count, "only the first one reached the runner");
                Assert.Equal(1, b.Ran, "ran");
                Assert.Equal(3, b.Refused, "refused");
                Assert.Equal(1, b.Failed, "failed");
                b.Dispose();
                var logged = string.Join("\n", Directory.GetFiles(dir, "*", SearchOption.AllDirectories).Select(File.ReadAllText));
                foreach (var word in new[] { "SECRET-KEY-11001", "FullName", "לקוח", "boom with a value" }) Assert.False(logged.Contains(word), "not in the log: " + word);
                Assert.Contains("SQL_REFUSED", logged, "a refusal is logged by its reason");
            });


            r.Run("erp accounts: the column lists name each of the study's 137 columns once (ID apart), and the INSERT uses only them", () =>
            {
                var all = AccountColumns.All().ToList();
                Assert.Equal(137, all.Count, "137 columns");
                Assert.Equal(all.Count, all.Distinct(StringComparer.OrdinalIgnoreCase).Count(), "each once");
                Assert.Null(AccountColumns.Compare(FakeAccounts.StudyColumns), "the study's table is the one this version writes");
                Assert.Contains("columns this version does not know: NewCol", AccountColumns.Compare(FakeAccounts.StudyColumns.Concat(new[] { "NewCol" })), "a new column is refused");
                Assert.Contains("columns missing: b2bflag", AccountColumns.Compare(FakeAccounts.StudyColumns.Where(c => c != "b2bflag")), "a missing one too");
                var sql = AccountColumns.InsertSql();
                Assert.True(sql.StartsWith("insert into dbo.Accounts ([AccountKey], [FullName], [SortGroup]"), sql.Substring(0, 80));
                Assert.Contains(" from dbo.Accounts t where t.[ID] = @template", sql, "copied from the template row only");
                foreach (var c in new[] { "Balance", "Sales", "Obligo", "Agent", "BankAccount", "SbCardNo", "SbCvv", "CustomerNote" })
                    Assert.False(Regex.IsMatch(sql, @"t\.\[" + c + @"\]"), "never copied from another customer: " + c);
                Assert.Contains("t.[Filter]", sql, "the office's filter is copied");
                Assert.Contains("t.[BalanceCode]", sql, "the balance code is copied");
                foreach (var word in new[] { ";", "--", "/*", "delete", "update ", "drop", "exec" }) Assert.False(sql.ToLowerInvariant().Contains(word), "no " + word);
            });

            r.Run("erp accounts: a new customer is one INSERT from the newest sort-100 template, read back, then committed", () =>
            {
                var db = new FakeAccounts();
                var a = Json.ParseObject(AccountWriter.Open(Albert(), () => db));
                Assert.Equal("opened", Json.Str(a, "outcome"), "opened");
                Assert.Equal("12237", Json.Str(a, "key"), "its key");
                Assert.Equal("16000", Json.Str(a, "template"), "the newest account in sort group 100 (by ID) is the template");
                Assert.Equal("columns,tax,name,taken,insert from 902", string.Join(",", db.Steps), "the checks, then the one insert");
                Assert.True(db.Committed && db.Disposed, "committed and closed");
            });

            r.Run("erp accounts: a tax id or an exact name already on a customer account answers its key and writes nothing", () =>
            {
                var db = new FakeAccounts();
                var card = Albert();
                card.TaxId = "51-4000001";
                var a = Json.ParseObject(AccountWriter.Open(card, () => db));
                Assert.Equal("exists", Json.Str(a, "outcome"), "exists");
                Assert.Equal("12236", Json.Str(a, "key"), "the account with the tax id (dashes and leading zeros do not matter)");
                Assert.Equal("tax", Json.Str(a, "by"), "by tax id");
                Assert.False(db.Committed, "nothing committed");
                Assert.False(db.Steps.Any(s => s.StartsWith("insert")), "no insert");
                db = new FakeAccounts();
                card = Albert();
                card.TaxId = "";
                card.Name = "  לקוח אחרון ";
                a = Json.ParseObject(AccountWriter.Open(card, () => db));
                Assert.Equal("name", Json.Str(a, "by"), "by the exact name");
                Assert.Equal("12236", Json.Str(a, "key"), "its key");
                db = new FakeAccounts();
                a = Json.ParseObject(AccountWriter.Open(Albert(), () => db));
                Assert.Equal("opened", Json.Str(a, "outcome"), "M00441's tax id is a supplier's (sort group 200): not a customer, so a new account opens");
            });

            r.Run("erp accounts: a taken key, another table, a non-Hebrew name column, no INSERT right, a bad card: nothing written", () =>
            {
                Func<FakeAccounts, AccountCard, string> run = (db, c) => { var o = Json.ParseObject(AccountWriter.Open(c, () => db)); Assert.False(db.Committed, "not committed"); Assert.False(db.Steps.Any(s => s.StartsWith("insert")), "no insert"); return Json.Str(o, "outcome") + ": " + Json.Str(o, "why"); };
                Assert.Equal("taken: the key is taken in Hashavshevet", run(new FakeAccounts(), Albert("16000")), "taken");
                var other = new FakeAccounts();
                other.Cols.Add("NewCol");
                Assert.Contains("refused: dbo.Accounts is not the table the study found", run(other, Albert()), "another version");
                Assert.Equal("refused: the name column is not Hebrew (code page 1255)", run(new FakeAccounts { CodePage = 1252 }, Albert()), "code page");
                Assert.Equal("refused: this Windows account may not add rows to dbo.Accounts", run(new FakeAccounts { Insert_ = false }, Albert()), "no right");
                Assert.Equal("refused: the key must be a customer key 10000-19999", run(new FakeAccounts(), Albert("20001")), "a supplier key");
                var longName = Albert();
                longName.Name = new string('א', 51);
                Assert.Equal("refused: the name is longer than 50", run(new FakeAccounts(), longName), "too long");
                var none = new FakeAccounts();
                none.Rows.RemoveAll(x => x.Item4 == 100);
                Assert.Equal("refused: no customer account in sort group 100 to copy the settings from", run(none, Albert()), "no template");
            });

            r.Run("erp accounts: an insert that adds two rows, or a row that reads back wrong, rolls back", () =>
            {
                var db = new FakeAccounts { InsertRows = 2 };
                var a = Json.ParseObject(AccountWriter.Open(Albert(), () => db));
                Assert.Equal("failed", Json.Str(a, "outcome"), "failed");
                Assert.False(db.Committed, "rolled back");
                Assert.True(db.Disposed, "closed");
            });

            r.Run("erp sql bridge: account-open goes to the writer, never through the read guard; the log has the key and outcome only", () =>
            {
                var ran = new List<string>();
                var dir = Path.Combine(Path.GetTempPath(), "gf-erp-acct-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                var log = new HostLog(dir);
                AccountCard got = null;
                var b = new ErpSqlBridge(new FakeRunner(ran), _ => { }, log, c => { got = c; return "{\"outcome\":\"opened\",\"key\":\"12237\",\"id\":1000,\"template\":\"12236\"}"; });
                var line = "{\"t\":\"sql\",\"module\":\"erp-hashavshevet\",\"id\":\"a1\",\"sql\":\"\",\"write\":\"account-open\",\"account\":{\"key\":\"12237\",\"name\":\"לקוח סודי\",\"taxId\":\"519000012\"}}";
                var ok = Json.ParseObject(b.Handle(line));
                Assert.Equal(true, ok["ok"], "answered");
                Assert.Equal("opened", Json.Str((Dictionary<string, object>)((List<object>)ok["rows"])[0], "outcome"), "the writer's answer is the one row");
                Assert.Equal("לקוח סודי", got.Name, "the card reached the writer");
                Assert.Equal(0, ran.Count, "the read runner was not asked");
                var bad = Json.ParseObject(b.Handle("{\"t\":\"sql\",\"module\":\"erp-hashavshevet\",\"id\":\"a2\",\"sql\":\"\",\"write\":\"account-delete\",\"account\":{}}"));
                Assert.Contains("the only write is account-open", Json.Str(bad, "error"), "no other write");
                var noWriter = new ErpSqlBridge(new FakeRunner(ran), _ => { }, null);
                Assert.Contains("no account writer", Json.Str(Json.ParseObject(noWriter.Handle(line)), "error"), "a bridge with no writer refuses");
                var other = Json.ParseObject(b.Handle(line.Replace("erp-hashavshevet", "whatsapp")));
                Assert.Equal(false, other["ok"], "another module never writes");
                Assert.Equal(1, b.Accounts, "one account");
                b.Dispose();
                noWriter.Dispose();
                var logged = string.Join("\n", Directory.GetFiles(dir, "*", SearchOption.AllDirectories).Select(File.ReadAllText));
                Assert.Contains("ACCOUNT_OPEN", logged, "logged");
                Assert.Contains("opened key 12237", logged, "the key and the outcome");
                foreach (var word in new[] { "לקוח סודי", "519000012" }) Assert.False(logged.Contains(word), "not in the log: " + word);
            });

            r.Run("erp state as the main service sees it: the module's state, or not-running when the service does not answer", () =>
            {
                Assert.Equal("not-running", ErpRuntime.ModuleState(null), "no answer");
                Assert.Equal("not-running", ErpRuntime.ModuleState("{"), "a broken answer");
                Assert.Equal("starting", ErpRuntime.ModuleState("{\"t\":\"state\",\"core\":null}"), "no core yet");
                Assert.Equal("running", ErpRuntime.ModuleState("{\"t\":\"state\",\"core\":{\"modules\":{\"erp-hashavshevet\":{\"state\":\"running\"}}}}"), "running");
                var o = ErpRuntime.OptionsFor(Options());
                Assert.Equal("erp", o.CoreService, "its core is the ERP one (GF_SERVICE=erp)");
                Assert.Equal(o.ErpDir, o.DataDir, "its own root is its data folder");
                Assert.Equal("GoldFlowErp", o.PipeName, "its own pipe");
            });

            r.Run("self-test with the Hashavshevet role: its service, its answer, its command line, its account", () =>
            {
                Func<SelfTestEnv, List<CheckLine>> erpLines = env =>
                {
                    var o = Options();
                    Directory.CreateDirectory(o.ConfigDir);
                    ConfigFile.Write(SetupRun.SetupFile(o), "{\"lang\":\"en\",\"roles\":[\"erp\"],\"kind\":\"plant\",\"dataDir\":null}\n");
                    env.ServiceStatus = () => "Running";
                    env.PipeState = () => "{\"core\":{\"core\":{\"roles\":[\"erp\"]}}}";
                    env.Acl = _ => new List<AclFinding>();
                    env.Token = (s, c) => 3600;
                    return SelfTest.Run(o, env).Where(l => l.Id.StartsWith("erp", StringComparison.Ordinal)).ToList();
                };
                var lines = erpLines(new SelfTestEnv());
                Assert.Equal("erp:Red", string.Join(",", lines.Select(l => l.Id + ":" + l.Level)), "not installed");
                lines = erpLines(new SelfTestEnv { ErpServiceStatus = () => "Stopped" });
                Assert.Equal("erp:Red", string.Join(",", lines.Select(l => l.Id + ":" + l.Level)), "stopped");
                Assert.Contains("Stopped", lines[0].Text, "says how");
                var running = "{\"core\":{\"modules\":{\"erp-hashavshevet\":{\"state\":\"running\",\"discovery\":{\"installed\":true,\"sql\":[\"ACME=Running\"]}}}}}";
                lines = erpLines(new SelfTestEnv { ErpServiceStatus = () => "Running", ErpPipeState = () => running, ErpImagePath = () => "\"C:\\a\\GoldFlowServer.exe\" erp-service", ErpWantedPath = "\"C:\\a\\GoldFlowServer.exe\" erp-service" });
                Assert.Equal("erp:Green", string.Join(",", lines.Select(l => l.Id + ":" + l.Level)), "green");
                Assert.Contains("ACME=Running", lines[0].Text, "with what it found");
                lines = erpLines(new SelfTestEnv { ErpServiceStatus = () => "Running", ErpPipeState = () => running, ErpImagePath = () => "\"C:\\old\\GoldFlowServer.exe\" erp-service", ErpWantedPath = "\"C:\\new\\GoldFlowServer.exe\" erp-service", ErpConfig = () => Json.ParseObject("{\"account\":\".\\\\x\",\"accountIsAdmin\":true}") });
                Assert.Equal("erp:Green,erp-path:Yellow,erp-account:Yellow", string.Join(",", lines.Select(l => l.Id + ":" + l.Level)), "an old command line and an administrator account are yellow");
                lines = erpLines(new SelfTestEnv { ErpServiceStatus = () => "Running", ErpPipeState = () => "{\"core\":{\"modules\":{\"erp-hashavshevet\":{\"state\":\"failed\"}}}}" });
                Assert.Equal("erp:Red", string.Join(",", lines.Select(l => l.Id + ":" + l.Level)), "a failed module");
            });
        }

        sealed class ThrowingSource : IErpSource
        {
            public IList<string> SubKeys(string path, bool wow64) { throw new UnauthorizedAccessException("no"); }
            public string Value(string path, string name, bool wow64) { throw new UnauthorizedAccessException("no"); }
            public IList<string> ValueNames(string path, bool wow64) { throw new UnauthorizedAccessException("no"); }
            public string ServiceState(string name) { throw new InvalidOperationException("no"); }
            public ErpFile FileInfo(string path) { throw new IOException("no"); }
        }

        // ── Windows (the CI job is an administrator) ──
        public static void Windows(Runner r)
        {
            r.Run("erp probe on Windows: the real registry and services are read without an error, and the answer is JSON", () =>
            {
                var f = ErpProbe.Read(new WindowsErpSource());
                Assert.Equal("", string.Join("; ", f.Errors), "no part failed");
                Json.ParseObject(f.ToJson());
            });

            r.Run("erp pipe ACL: Administrators and its own account full; the main service (LocalService) may only read and write; network denied", () =>
            {
                var me = WindowsIdentity.GetCurrent().User;
                var ps = StatusPipe.BuildSecurity(me, new[] { RootDacl.LocalService });
                var rules = ps.GetAccessRules(true, false, typeof(SecurityIdentifier)).Cast<System.IO.Pipes.PipeAccessRule>().ToList();
                var ls = rules.Single(x => (SecurityIdentifier)x.IdentityReference == RootDacl.LocalService);
                Assert.Equal(System.Security.AccessControl.AccessControlType.Allow, ls.AccessControlType, "LocalService allowed");
                Assert.True((ls.PipeAccessRights & System.IO.Pipes.PipeAccessRights.ChangePermissions) == 0, "but not to change the ACL");
                Assert.True(rules.Any(x => (SecurityIdentifier)x.IdentityReference == new SecurityIdentifier(WellKnownSidType.NetworkSid, null) && x.AccessControlType == System.Security.AccessControl.AccessControlType.Deny), "network denied");
            });

            r.Run("erp account on Windows: a new local account, not an administrator, gets \"Log on as a service\"", () =>
            {
                var name = "gfci-erp-" + Guid.NewGuid().ToString("N").Substring(0, 6);
                try
                {
                    ErpWindowsAccount.CreateOrReset(name, ErpAccount.NewPassword());
                    var sid = ErpWindowsAccount.Sid(@".\" + name);
                    Assert.Equal(false, ErpWindowsAccount.IsAdministrator(sid) == true, "not an administrator");
                    ErpWindowsAccount.GrantLogonAsService(sid);
                    ErpWindowsAccount.GrantLogonAsService(sid);
                    ErpWindowsAccount.CreateOrReset(name, ErpAccount.NewPassword());
                    Assert.Equal(sid, ErpWindowsAccount.Sid(name), "made again: the same account, a new password");
                }
                finally
                {
                    using (var ctx = new System.DirectoryServices.AccountManagement.PrincipalContext(System.DirectoryServices.AccountManagement.ContextType.Machine))
                    using (var u = System.DirectoryServices.AccountManagement.UserPrincipal.FindByIdentity(ctx, name))
                        if (u != null) u.Delete();
                }
            });

            r.Run("erp service on Windows: created by the setup's own call, it runs discovery as its account and answers on its pipe; disabled, not deleted", ErpServiceEndToEnd);
        }

        static void ErpServiceEndToEnd()
        {
            var exe = WindowsTests.Need("GF_TEST_HOST_EXE");
            var app = WindowsTests.Need("GF_TEST_APP_DIR");
            var name = "GoldFlowErpCi";
            var pipe = "GoldFlowErpCi-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            // the runner's service runs as LocalSystem (a test account would need a password and a profile); the ERP root is its own
            var erpDir = WindowsTests.ProtectedDir(AclCheck.LocalSystem);
            var iface = PortableTests.Temp();
            File.WriteAllText(Path.Combine(iface, "keep.txt"), "untouched");
            Directory.CreateDirectory(Path.Combine(erpDir, "config"));
            ConfigFile.Write(ErpConfig.File(erpDir), ErpConfig.Json(@"NT AUTHORITY\SYSTEM", null, iface, Path.Combine(iface, "none.bat"), DateTimeOffset.Now));
            Func<string, string> q = s => "\"" + s + "\"";
            var bin = ErpServiceControl.BinaryPath(exe, new[] { "--erp-dir", q(erpDir), "--erp-pipe", pipe, "--app-dir", q(app), "--node", q(WindowsTests.Node), "--restart-first-ms", "1000" });
            WindowsTests.Sc("stop " + name);
            WindowsTests.Sc("delete " + name);
            try
            {
                ErpServiceControl.Install(name, bin, null, null);
                var cfg = ErpServiceControl.Config(name);
                Assert.True(cfg.HasValue, "installed");
                Assert.Equal(bin, cfg.Value.Value, "its command line");
                using (var sc = new ServiceController(name))
                {
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
                    var state = WindowsTests.WaitState(pipe, s => Regex.IsMatch(s, "\"erp-hashavshevet\":\\{\"state\":\"running\""), 60000);
                    Assert.Contains("\"service\":\"erp\"", state, "the ERP host");
                    Assert.Contains("\"parts\":[\"discovery\",\"queries\"]", state, "the parts of this version");
                    Assert.Contains("\"queries\":{\"state\":\"waiting-token\"", state, "the queries wait for the site token from the main service");
                    Assert.Contains("\"siteToken\":false", state, "none was handed");
                    Assert.Contains("\"sql\":{\"ran\":0", state, "and not one statement ran");
                    Assert.True(!state.Contains("\"heartbeat\""), "nothing else runs there");
                    Assert.True(File.Exists(Path.Combine(erpDir, "discovery.json")), "discovery written in its own root");
                    Assert.Equal("keep.txt", string.Join(",", Directory.GetFiles(iface).Select(Path.GetFileName)), "the interface folder as it was");
                    Assert.Equal("untouched", File.ReadAllText(Path.Combine(iface, "keep.txt")), "and its file");
                    Assert.Contains("unknown verb", StatusPipe.Query(pipe, "run cmd.exe"), "it runs nothing on request");
                }
                ErpServiceControl.SetBinaryPath(name, bin + " ");
                Assert.Equal(bin + " ", ErpServiceControl.Config(name).Value.Value, "the command line set again (a Store update moved the package)");
                Assert.True(ErpServiceControl.Disable(name), "disabled");
                using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + name))
                    Assert.Equal(4, (int)k.GetValue("Start"), "Start = Disabled, and the entry is still there");
            }
            finally
            {
                WindowsTests.Sc("stop " + name);
                Thread.Sleep(1000);
                Console.WriteLine("     " + WindowsTests.Sc("delete " + name).Trim());
            }
        }
    }
}
