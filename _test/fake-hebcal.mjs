// לוח חגים מינימלי לבדיקה: ראש השנה ויום כיפור תשפ״ז (2026), סוכות, שמחת תורה
export const flags = { CHAG: 1, CHOL_HAMOED: 2 };
const D = (m, d, desc, f) => ({ getFlags: () => f, getDesc: () => desc, getDate: () => ({ greg: () => new Date(2026, m - 1, d) }) });
export const HebrewCalendar = {
  calendar: ({ year }) => year === 2026 ? [
    D(9, 12, "Rosh Hashana 5787", 1), D(9, 13, "Rosh Hashana II", 1),
    D(9, 21, "Yom Kippur", 1), D(9, 26, "Sukkot I", 1), D(9, 27, "Sukkot II (CH''M)", 2),
    D(10, 3, "Shmini Atzeret", 1),
  ] : [],
};
