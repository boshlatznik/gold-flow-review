-- בעלים 4.11.2026: סוכן המערכת הישנה מצטרף לפעמון (ntfy.sh החינמי, בלי הבטחת זמינות). פעמון שנפל לא מעכב דבר, ולכן אף אחד לא מרגיש בו: זה מה שמוצג במסך מערכת ישנה.
-- bell_poll_fails: כמה פעמים ברצף הסוכן לא הצליח לשאול את הפעמון (הוא שולח עם hello).
-- bell_ring_error: מה שקרה לצלצול האחרון של האתר (סטטוס, או "לא ענה"; ריק = עבר). בלי הנושא.
alter table legacy_sync
  add column if not exists bell_poll_fails integer not null default 0,
  add column if not exists bell_ring_error text not null default '',
  add column if not exists bell_ring_error_at timestamptz;
