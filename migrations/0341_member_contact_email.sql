-- Sales agent's own contact email (the owner 7.12: "אם חסר פרטים של הסוכן יהיה ניתן למלא, זה יתפוס לסוכן בכל הצעה ובכל מקום שנדרש באתר").
-- An agent who signs in by user name has no real account email, so the quote send dialog had nowhere to keep one. Additive and empty by default:
-- the account email stays the login; this is only where the agent's mail goes when the account has none (or the agent wants another).
-- The agent's phone already lives in members.phone. Down: alter table members drop column contact_email;
alter table members add column if not exists contact_email text not null default '';
