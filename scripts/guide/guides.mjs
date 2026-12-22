// מדריך לכל סוג מנהל (משתמש, 16.10.2026). role = תפקיד הניהול (rules/roles); הקבצים: public/guide/<role>.html + .pdf.
// אותה רשימה משמשת את build.mjs ואת מרכז ההדרכה (src/lib/mes/rules/learn.ts מייבא אותה).
export const GUIDES = [
  { role: "owner", name: "מדריך הבעלים" },
  { role: "admin", name: "מדריך מנהל אדמיניסטרציה" },
  { role: "production", name: "מדריך מנהל ייצור" },
  { role: "print", name: "מדריך מנהל הדפסה" },
  { role: "prepress", name: "מדריך מנהל קדם דפוס" },
  { role: "sales", name: "מדריך מנהל מכירות" },
];
