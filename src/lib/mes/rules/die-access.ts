/**
 * מי רשאי לקרוא ומי לשנות את מחסן המבלטים (Dies PR A, 23.11.2026).
 *  - קריאה: ייצור, קדם דפוס, בעלים — או מי שסומן לו dies.read בכרטיס העובד (הרשאת ליבה, src/modules/registry.ts CORE_GRANTS).
 *  - כתיבה: ייצור, קדם דפוס, בעלים בלבד. ההרשאה לא נותנת כתיבה, ולא מוסיפים admin לתפקידי המבלטים.
 * טהור, בלי מסד: נבדק גם בבדיקות השרת. requireDieRead / requireDieWrite (api/dies.ts) זורקות את אותה הודעה כמו requireRole.
 */
import { hasRole, type Who } from "@/lib/mes/rules/roles";
import { hasGrant } from "@/modules/registry";

export const DIES_READ_GRANT = "dies.read";

export const canWriteDies = (who: Who): boolean => hasRole(who, "production", "prepress");
export const canReadDies = (who: Who): boolean => canWriteDies(who) || hasGrant(who, DIES_READ_GRANT);
