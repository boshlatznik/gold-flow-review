import { useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { hasRole } from "@/lib/mes/rules/roles";
import { allGrants, hasModule } from "@/modules/registry";

/**
 * שקע בכרטיס העובד (components/manage-people.tsx): ההרשאות שהמודולים הדולקים במפעל נותנים לאדם (member_grants).
 * מודול כבוי — ההרשאה שלו לא מוצגת. למשל מחסנאי (מודול הרכש): פותח את קבלת הסחורה גם לעובד ולמשתמש של ספק חיצוני.
 * הרשאת ליבה (בלי מודול, CORE_GRANTS — dies.read) מוצגת תמיד.
 */
export function MemberGrants({ grants, busy, onSave }: { grants: string[]; busy: boolean; onSave: (grantId: string, on: boolean) => void }) {
  const profile = useProfile();
  const { t } = useT();
  // a grant only the owner gives (ownerOnly, e.g. attendance.selfFix) is not shown to anyone else: the server refuses them anyway
  const owner = hasRole(profile, "owner");
  const shown = allGrants().filter((g) => (g.module === null || hasModule(profile, g.module)) && (!g.ownerOnly || owner));
  if (!shown.length) return null;
  return (
    <>
      {shown.map((g) => {
        const hint = g.hintKey ? t(g.hintKey as MessageKey) : g.hint;
        return (
          <label key={g.id} className="mt-1 flex w-fit cursor-pointer items-center gap-2 text-sm" title={hint}>
            <input type="checkbox" className="size-5" checked={grants.includes(g.id)} disabled={busy} onChange={(e) => onSave(g.id, e.target.checked)} />
            {g.labelKey ? t(g.labelKey as MessageKey) : g.label}
          </label>
        );
      })}
    </>
  );
}
