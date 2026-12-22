/**
 * איפה לקוח מוזכר מחוץ לכרטיס שלו. ההיסטוריה מצביעה על שם הלקוח (ועל המזהה בפריטים ובמקומות האספקה),
 * ולכן מחיקה ומיזוג עוברים על הרשימה הזו (api/customer-delete). בדיקה משווה אותה למסד: טבלה חדשה לא נשארת מאחור.
 *
 * history: true — מה שמונע מחיקה (הלקוח נשאר רק במיזוג). false — שייך לכרטיס ונמחק או עובר איתו.
 * unique — שאר העמודות במפתח ייחודי יחד עם הלקוח: במיזוג, כשלשני הכרטיסים יש שורה לאותו מפתח, נשארת השורה של הכרטיס שנשאר
 *   (כמו שדות הכרטיס, שעוברים רק כשהם ריקים בו), ושל הכפילות יוצאת — אחרת המיזוג נופל על המפתח.
 * later — טבלה ממיגרציה שעוד לא בהכרח רצה: מיזוג מדלג עליה כשהיא לא קיימת (הקוד עולה לפני המיגרציה ולא שובר מיזוג).
 */
export type CustomerRef = { table: string; column: string; label: string; history: boolean; unique?: string[]; later?: boolean };

export const CUSTOMER_REFS: CustomerRef[] = [
  { table: "orders", column: "customer", label: "פקעות", history: true },
  { table: "deliveries", column: "customer", label: "תעודות משלוח", history: true },
  { table: "quotes", column: "customer", label: "הצעות מחיר", history: true },
  { table: "pallets", column: "customer", label: "משטחים", history: true },
  { table: "ship_scans", column: "customer", label: "סריקות משלוח", history: true },
  { table: "order_drafts", column: "customer", label: "טיוטות הזמנה", history: true },
  // כל כרטיס מקבל שורה ברשימת המיילים מעצמו (loadPartners), לכן היא לא היסטוריה
  { table: "partners", column: "customer_name", label: "שורות ברשימת המיילים", history: false },
  { table: "dies", column: "legacy_customer", label: "מבלטים", history: true },
  { table: "die_legacy_uses", column: "customer", label: "שימושי מבלט ישנים", history: true },
  { table: "pantone_legacy_uses", column: "customer", label: "שימושי פנטון ישנים", history: true },
  { table: "items", column: "customer_id", label: "פריטים", history: true },
  { table: "customer_contacts", column: "customer", label: "אנשי קשר", history: false },
  { table: "customer_ship_locations", column: "customer_id", label: "מקומות אספקה", history: false },
  // טבלאות שנוספו בלי להירשם כאן (הבדיקה השומרת נפלה מאז, 24.11.2026). כולן היסטוריה: מחיקה נדחית ומציעה מיזוג, ושום דבר לא הולך לאיבוד
  { table: "customer_labels", column: "customer", label: "תוויות לקוח", history: true, unique: ["item_code"] },
  { table: "customer_signs", column: "customer", label: "שלטי לקוח", history: true, unique: ["item_code", "details"] },
  { table: "item_pack", column: "customer", label: "אריזת פריטים", history: true },
  { table: "intake_learning", column: "customer", label: "לימוד קליטת הזמנות", history: true },
  // the customer's item memory (INTAKE-C): it belongs to the card. A merge moves it; where both cards know the same key, the kept card's entry stays
  { table: "customer_item_memory", column: "customer", label: "זיכרון פריטים", history: false, unique: ["match_kind", "match_key"] },
  // כללים שנלמדו מתיקוני המשרד (שלב B): שייכים לכרטיס — נמחקים איתו ועוברים איתו במיזוג, לא מונעים מחיקה
  { table: "intake_rules", column: "customer", label: "כללי קליטה שנלמדו", history: false, later: true },
  { table: "stock_programs", column: "customer", label: "תוכניות מלאי", history: true, unique: ["item_code"] },
  { table: "stock_programs", column: "customer_id", label: "תוכניות מלאי", history: true },
  { table: "stock_calloffs", column: "customer", label: "משיכות מהמלאי", history: true },
  { table: "stop_confirmations", column: "customer", label: "אישורי עצירה", history: true },
  { table: "tasks", column: "customer", label: "משימות", history: true },
  // DISPATCH-V2 (0326): משימות לנהג — היסטוריה של הלקוח (מחיקה נדחית ומציעה מיזוג; מיזוג מעביר)
  { table: "truck_tasks", column: "customer", label: "משימות לנהג", history: true },
  // חתימה בוואטסאפ (0328): הקישורים ותור האיחוד שייכים לכרטיס — עוברים איתו במיזוג ונמחקים איתו; לא מונעים מחיקה
  { table: "wa_sign_links", column: "customer", label: "קישורי חתימה בוואטסאפ", history: false, later: true },
  { table: "wa_sign_pending", column: "customer", label: "תעודות שממתינות לשליחה בוואטסאפ", history: false, later: true },
  // פתיחת חשבון בחשבשבת (0369): שורה אחת ללקוח. במיזוג, כשלשניהם יש בקשה, נשארת של הכרטיס שנשאר. מחיקה: on delete cascade
  { table: "hash_account_requests", column: "customer_id", label: "פתיחת חשבון בחשבשבת", history: false, unique: ["plant_id"], later: true },
];

/** שדות הכרטיס שבמיזוג עוברים אל הכרטיס שנשאר רק כשהם ריקים בו */
export const MERGE_FILL_TEXT = ["customer_no", "tax_id", "contact", "phone", "email", "address", "city", "docs_address", "docs_emails", "hs_code", "currency", "incoterms", "doc_lang", "payment_terms", "hash_agent_name"];

export type CustomerUse = { label: string; count: number };

/** "95 פקעות · 3 משטחים" */
export function usesText(uses: CustomerUse[]): string {
  return uses.map((u) => `${u.count.toLocaleString("he-IL")} ${u.label}`).join(" · ");
}
