import type { T } from "./t";

/**
 * שורת הפרטים של הפקע (specSummary בשרת, נשמרת בעברית ב־orders.details): חלק חלק בשפת העובד — לתצוגה בלבד.
 * מה שלא מזוהה (כותרת, הערה שהוקלדה) נשאר כמו שהוזן; בעברית יוצא אותו נוסח.
 */
export function detailsText(details: string, { t, value }: Pick<T, "t" | "value">) {
  return details
    .split(" · ")
    .map((part) => {
      const end = /^לקוח סופי: (.+)$/.exec(part);
      if (end) return t("st.spEnd", { v: end[1]! });
      const colors = /^הדפסה (\S+\/\S+)$/.exec(part);
      if (colors) return t("st.spColors", { v: colors[1]! });
      const die = /^שטאנץ(?: (.+))?$/.exec(part);
      if (die) return t("st.spDie", { v: die[1] ?? "" }).trim();
      const glue = /^הדבקה: (.+)$/.exec(part);
      if (glue) return t("st.spGlue", { v: value(glue[1]!) });
      const pack = /^אריזה: (.+)$/.exec(part);
      if (pack) return t("st.spPack", { v: value(pack[1]!) });
      const gsm = /^(.*?) ?(\d[\d.]*) גרם$/.exec(part);
      if (gsm) return [value(gsm[1]!), t("st.spGsm", { g: gsm[2]! })].filter(Boolean).join(" ");
      return value(part);
    })
    .join(" · ");
}
