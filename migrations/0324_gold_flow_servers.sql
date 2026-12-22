-- GOLD FLOW Server, צד האתר (docs/specs/gold-flow-server.md §3, §5a, §7, §9; הבעלים 1.12.2026: "תוכנה אחת עושה הכל").
-- כל מחשב (מפעל או ספק חיצוני) מתחבר בקוד חד-פעמי מניהול ← שרתים, נרשם עם מפתח ציבורי (ECDSA P-256) ומקבל טוקן של שעה.
-- באתר נשמרים רק מפתחות ציבוריים וגיבובים: אין כאן אף סוד בטקסט גלוי. הפקודות לשרת הן רשימה סגורה (check), אין "הרץ קוד".
-- תוספתי בלבד: חמש טבלאות חדשות, בלי לגעת בטבלה קיימת.
-- Down (ידני): drop table server_events, server_commands, server_pair_codes, server_releases, servers;
set local lock_timeout = '5s';

create table if not exists servers (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  -- ספק חיצוני: הספק שהקוד נוצר בשבילו. ריק = מחשב של המפעל. נקבע בחיבור ולא משתנה (§9)
  partner_id text not null default '',
  kind text not null check (kind in ('plant', 'supplier')),
  name text not null default '',
  computer text not null default '',
  os text not null default '',
  profile text not null default '',
  -- התפקידים שסומנו באשף (main / print / erp / whatsapp / supplier-print), כפי שהשרת מדווח. תוויות בלבד
  roles jsonb not null default '[]'::jsonb,
  -- המודולים שהשרת מדווח שדולקים, אחרי סינון לפי kind (ספק: רק supplier-print / printers / cache)
  modules jsonb not null default '[]'::jsonb,
  -- המפתח הציבורי של המכשיר (SPKI, base64). המפתח הפרטי לא יוצא מהמחשב (CNG, non-exportable)
  public_key text not null,
  key_alg text not null default 'ecdsa-p256' check (key_alg in ('ecdsa-p256')),
  paired_at timestamptz not null default now(),
  paired_by text not null default '',
  revoked_at timestamptz,
  revoked_by text not null default '',
  -- הזמן שבו הוצא ה־nonce האחרון שנוצל לטוקן: nonce ישן או שנוצל כבר לא מתקבל שוב
  token_nonce_at timestamptz,
  token_at timestamptz,
  last_hello_at timestamptz,
  version text not null default '',
  -- first = מקבל עדכון רגיל קודם (GOLD-SERVER), main = כל השאר אחרי 24 שעות (§7)
  ring text not null default 'main' check (ring in ('first', 'main')),
  pinned_version text not null default '',
  -- מצב לא סודי שהשרת מדווח ב־hello: מצב כל מודול, דיסק, סיכומים. נחתך בגודל
  status jsonb not null default '{}'::jsonb
);
create index if not exists servers_plant on servers (plant_id);

create table if not exists server_pair_codes (
  id text primary key,
  -- HMAC-SHA256 של הקוד (מפתח GOLD_SERVER_TOKEN_SECRET). הקוד עצמו לא נשמר
  code_hash text not null unique,
  plant_id text not null references plants(id) on delete cascade,
  partner_id text not null default '',
  profile text not null,
  name text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  server_id text,
  -- ניסיונות שנכשלו על קוד נכון (מפתח פגום וכדומה). בחמישה הקוד נשרף
  tries integer not null default 0
);
create index if not exists server_pair_codes_plant on server_pair_codes (plant_id, created_at);

create table if not exists server_commands (
  id text primary key,
  server_id text not null references servers(id) on delete cascade,
  -- רשימה סגורה (§9). פועל חדש = מיגרציה חדשה + גרסת תוכנה שמכירה אותו. אין פועל שמריץ קוד או סקריפט
  verb text not null check (verb in ('pin', 'rollback', 'selftest', 'send-logs', 'rediscover', 'rotate-key', 'cutover')),
  args jsonb not null default '{}'::jsonb,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'sent', 'done', 'failed', 'cancelled')),
  sent_at timestamptz,
  result jsonb,
  done_at timestamptz
);
create index if not exists server_commands_server on server_commands (server_id, status);

create table if not exists server_events (
  id text primary key,
  -- ריק בניסיון חיבור שנכשל (אין עדיין שרת)
  server_id text,
  plant_id text,
  at timestamptz not null default now(),
  kind text not null check (kind in ('paired', 'pair_refused', 'revoked', 'token_refused', 'update_applied', 'update_refused', 'rollback', 'cutover', 'command', 'parity', 'selftest')),
  detail jsonb not null default '{}'::jsonb
);
create index if not exists server_events_server on server_events (server_id, at);
-- הגבלת ניסיונות החיבור: ספירה לפי סוג וזמן (לכל כתובת IP, ובסך הכול)
create index if not exists server_events_kind_at on server_events (kind, at);

create table if not exists server_releases (
  version text primary key,
  urgency text not null default 'normal' check (urgency in ('normal', 'critical')),
  urgency_reason text not null default '' check (urgency_reason in ('', 'security', 'printing-broken', 'sync-broken')),
  manifest_url text not null,
  manifest_sha256 text not null,
  published_at timestamptz not null default now(),
  paused boolean not null default false,
  notes text not null default ''
);
