import type { MessageKey } from "./he";

/**
 * ספר שפה: הטקסטים של המסך (ui, אותם מפתחות כמו בעברית), ושמות לפי מזהה — תחנות, מאפייני תחנה (center.key),
 * סוגי תנועות, הודעות שרת (לפי הנוסח העברי המדויק, ו־{x} למה שמשתנה בהודעה) וערכים קבועים של מאפיינים (לתצוגה בלבד: מה שנשמר נשאר בעברית). מה שחסר — מוצג בעברית.
 */
export type Book = {
  ui: Record<MessageKey, string>;
  centers: Record<string, string>;
  traits: Record<string, string>;
  moves: Record<string, string>;
  server: Record<string, string>;
  values: Record<string, string>;
};
