-- LOGIX שלב 3: קליטת תעודה שנחתמה ביד, מצילום (החלטת בעלים 8). המשרד או הנהג מעלים צילום, ומנהל מאשר.
-- רק האישור קובע POD, ב־pod_method = 'paper' ובלי חתימה דיגיטלית מזויפת (pod_signer נשאר ריק).
-- הצילום עצמו ב־Blob, כמו pod_photos (ref = blob:… או data URL כשאין Blob); לא במסד.
create table if not exists delivery_paper_proofs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  ref text not null,
  mime text not null default 'image/jpeg',
  uploaded_by text not null default '',
  uploaded_kind text not null default 'office',
  uploaded_at timestamptz not null default now(),
  reviewed_by text,
  reviewed_at timestamptz,
  decision text,
  review_note text
);
create index if not exists delivery_paper_proofs_open_idx on delivery_paper_proofs (plant_id, uploaded_at) where reviewed_at is null;
create index if not exists delivery_paper_proofs_doc_idx on delivery_paper_proofs (delivery_id);
