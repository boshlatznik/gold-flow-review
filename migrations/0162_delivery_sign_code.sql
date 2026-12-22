-- קוד אקראי של תעודת משלוח (בעלים 4.11: "ה QR צריך להיות בתחתית התעודה"). נוצר בהנפקה ומודפס ב־QR. תעודה ישנה נשארת בלי קוד, ומודפסת כמו שהייתה.
alter table deliveries add column if not exists sign_code text;
create unique index if not exists deliveries_sign_code_idx on deliveries (sign_code) where sign_code is not null;
