-- משימות ותזכורות לפי תפקיד (בסגנון monday): משימה לתפקיד (owner / sales / print / production / admin),
-- לעובדי תחנה (center:<תחנה>) או לאדם מסוים; אפשר לקשר לפקע ולתחנה. ציר זמן, לוח ורשימה — tasks-api.ts.
create table if not exists tasks (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  title text not null,
  description text not null default '',
  -- todo = לביצוע, doing = בעבודה, waiting = ממתין, done = בוצע
  status text not null default 'todo',
  -- low / normal / high
  priority text not null default 'normal',
  -- תפקיד ניהול, או "center:<id>" — עובדי התחנה; ריק כשיש אחראי מסוים
  assignee_role text not null default '',
  assignee_user_id text,
  start_date date,
  due_date date,
  work_order_id text references work_orders(id) on delete cascade,
  center_id text,
  -- תלות פשוטה: המשימה מתחילה אחרי משימה אחרת
  depends_on text references tasks(id) on delete set null,
  -- נוצרה מכלל מערכת (task_rules) — אחת לכל (כלל, פקע)
  rule_id text,
  created_by text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists tasks_plant_status_idx on tasks (plant_id, status, due_date);
create index if not exists tasks_plant_wo_idx on tasks (plant_id, work_order_id);
create unique index if not exists tasks_rule_once on tasks (plant_id, rule_id, work_order_id) where rule_id is not null;

-- תזכורת למשימה: X ימי עבודה לפני היעד, כשהפקע נכנסת לתחנה, או כשמישהו משנה סטטוס (למי שיצר)
create table if not exists task_reminders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  task_id text not null references tasks(id) on delete cascade,
  remind_days_before integer,
  on_enter_station text,
  on_status_change boolean not null default false,
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists task_reminders_task_idx on task_reminders (task_id);

-- כללי מערכת: כשפקע נכנסת לתחנה — משימה לתפקיד, עם יעד ותזכורת
create table if not exists task_rules (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  -- enter_station (כרגע הסוג היחיד)
  kind text not null default 'enter_station',
  center_id text not null,
  -- כותרת: {wo} מספר הפקע, {customer} לקוח, {station} התחנה
  title text not null,
  assignee_role text not null,
  due_workdays integer not null default 0,
  remind_days_before integer not null default 0,
  priority text not null default 'normal',
  active boolean not null default true,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists task_rules_plant_idx on task_rules (plant_id, active, center_id);
