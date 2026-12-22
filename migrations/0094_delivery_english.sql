-- תעודת משלוח באנגלית (Packing List, סדרה P) ופירוט משטחים / קרטונים / משקל (משתמש, 14.10.2026)
-- • כרטיס לקוח: לקוח חו״ל (בלי מע״מ), HS CODE (חובה ללקוח חו״ל), מטבע ותנאי מכר (Incoterms)
-- • תעודה: שפה (he / en), משטחים, קרטונים, יח׳ בקרטון, משקל קרטון (ק״ג) ומשקל כללי, HS ו־Incoterms כפי שהודפסו

alter table customers add column if not exists foreign_customer boolean not null default false;
alter table customers add column if not exists hs_code text not null default '';
alter table customers add column if not exists currency text not null default '';
alter table customers add column if not exists incoterms text not null default '';

alter table deliveries add column if not exists lang text not null default 'he';
alter table deliveries add column if not exists pallets integer not null default 0;
alter table deliveries add column if not exists cartons integer not null default 0;
alter table deliveries add column if not exists per_carton integer not null default 0;
alter table deliveries add column if not exists carton_kg numeric not null default 0;
alter table deliveries add column if not exists weight_kg numeric not null default 0;
alter table deliveries add column if not exists hs_code text not null default '';
alter table deliveries add column if not exists incoterms text not null default '';
