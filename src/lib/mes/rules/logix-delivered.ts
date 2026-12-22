/**
 * LOGIX: הגדרה אחת של "נמסר", משותפת ל־OTIF (logix.server.ts) ולחריג "מובטח שעבר" (logix-ops.server.ts).
 * נמסר = שורה בתעודת משלוח (kind note) שנחתמה או סומנה כנמסרה: status shipped, ביום של החתימה (ואחרת של היציאה) בשעון ישראל.
 * הכמות: מסירה חלקית שהוחלה בחתימה (delivered_at, LOGIX שלב 3) — מה שנמסר בפועל (delivered_qty); בלי מסירה חלקית — qty של השורה.
 * אותו כלל כמו hashLinesFor ב־api/delivery.ts (מה שעובר לחשבשבת).
 *
 * טקסט SQL ל־sql.query: שורות (order_id, day, qty) של מפעל אחד. plantParam = הפרמטר של המפעל, למשל "$1".
 */
export const deliveredLinesSql = (plantParam: string) => `
  select l.order_id, (coalesce(d.pod_signed_at, d.shipped_at) at time zone 'Asia/Jerusalem')::date as day,
         (case when l.delivered_at is not null then coalesce(l.delivered_qty, 0) else l.qty end) as qty
  from delivery_lines l join deliveries d on d.id = l.delivery_id
  where d.plant_id = ${plantParam} and d.status = 'shipped' and d.kind = 'note' and coalesce(d.pod_signed_at, d.shipped_at) is not null
`;
