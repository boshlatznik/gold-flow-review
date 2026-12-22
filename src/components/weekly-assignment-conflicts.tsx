import type { WeekPlanView } from "@/lib/mes/api";
import { fmtDate } from "@/lib/mes/rules/dates";

export function WeeklyAssignmentConflicts({ conflicts }: { conflicts: WeekPlanView["assignmentConflicts"] }) {
  return (
    <details className="rounded-2xl border border-[#D9AD4B] bg-card p-4" open>
      <summary className="cursor-pointer font-bold text-title">תעודות ששובצו בכמה ימים ({conflicts.length})</summary>
      <ul className="mt-3 grid gap-2">
        {conflicts.map((doc) => (
          <li key={doc.deliveryId} className="rounded-lg border border-line p-3 text-sm">
            <p className="font-semibold">תעודה {doc.document} · {doc.customer}</p>
            <ul className="mt-1 grid gap-1">
              {doc.assignments.map((item) => (
                <li key={JSON.stringify([item.day, item.deviceId])}><time dateTime={item.day}>{fmtDate(item.day)}</time> · {item.truck}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}
