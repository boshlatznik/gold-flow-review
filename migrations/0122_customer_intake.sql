-- קליטת לקוח חדש (בעלים 25.10.2026): טלפון לאיש קשר; כרטיס שנפתח בקליטה — מי פתח ומתי
alter table customer_contacts add column if not exists phone text not null default '';
alter table customers add column if not exists created_by text not null default '';
