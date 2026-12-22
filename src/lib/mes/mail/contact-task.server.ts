/**
 * פנייה מטופס יצירת הקשר של האתר הציבורי (site/) → משימה למפעל הבית, לתפקיד בעלים. בלי מייל ובלי שירות מייל חיצוני.
 * המפעל הבית = המפעל הראשון שאינו מפעל ניסיון (אותו כלל של trial.ts homePlantId). הסיכום (נושא + הודעה) הוא מה שנכתב למשימה.
 * נקרא רק מתוך /api/public/contact, אחרי הוולידציה וההגבלה ב־rules/mail-contact-form.ts.
 */
import { getSql } from "@/lib/db";
import { homePlantId } from "@/lib/mes/api/core";

/** יוצר משימה "לעבודה" למפעל הבית לתפקיד בעלים. false — אין מפעל בית (הפנייה לא נשמרה) */
export async function createContactTask(title: string, text: string): Promise<boolean> {
  const sql = await getSql();
  // the home-plant rule lives in one place (api/core.ts homePlantId)
  const home = await homePlantId(sql);
  if (!home) return false;
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, created_by, created_by_name)
    values (${crypto.randomUUID()}, ${home}, ${title.slice(0, 200)}, ${text}, 'todo', 'normal', 'owner', 'site', 'האתר הציבורי')
  `;
  return true;
}
