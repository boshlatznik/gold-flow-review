-- מדפסת למכונה מסוימת (בעלים 4.11: "אפשר לי גם בחירת מדפסת למכונה ספציפית - אפשר אחת לכל השלב ללא בחירה למכונה אם רוצים").
-- בלי שורה כאן המכונה מדפיסה במדפסת של השלב (station_printers).
create table if not exists machine_printers (
  machine_id text not null references machines(id) on delete cascade,
  kind text not null,
  plant_id text not null references plants(id) on delete cascade,
  printer_id text not null references printers(id) on delete cascade,
  primary key (machine_id, kind)
);
create index if not exists machine_printers_plant_idx on machine_printers (plant_id);
