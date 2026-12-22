/**
 * שורת "בדיקה בחשבשבת" בכרטיס של הזמנה מהמייל (mail/hash-check.ts): לא נבדק / אין מסמך / נמצא (באדום, עם המסמכים) / לא ענתה.
 * "אין פקע ב־GOLD FLOW" לא אומר שההזמנה חדשה: היא יכולה להיות בחשבשבת כהזמנה, תעודת משלוח או חשבונית (בעלים 18.11.2026).
 * רק מציג ומבקש בדיקה; ההחלטה (פתיחה / דחייה ככפילות) בכפתורים של הכרטיס.
 */
import { AlertTriangle, RefreshCw, Search, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { plantTime } from "@/components/job-moves";
import type { HashCheck, HashGate } from "@/lib/mes/mail/hash-check";
import { fmtDate } from "@/lib/mes/rules/dates";

export function HashCheckLine({
  check,
  gate,
  checking,
  busy,
  onCheck,
  onRejectDuplicate,
}: {
  check: HashCheck | undefined;
  /** מה חוסם פתיחה בלי אישור מפורש (רק להזמנה חדשה) */
  gate: HashGate | undefined;
  checking: boolean;
  busy: boolean;
  onCheck: () => void;
  onRejectDuplicate: () => void;
}) {
  const { t } = useT();
  const own = (check?.docs ?? []).filter((d) => d.sameCustomer);
  const others = (check?.docs ?? []).filter((d) => !d.sameCustomer);
  const found = check?.state === "found";
  const nos = (check?.orderNos ?? []).join(", ");
  const checkButton = (
    <button
      type="button"
      disabled={checking}
      onClick={onCheck}
      data-testid="card-hash-check"
      className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-line bg-card px-3 text-sm font-semibold disabled:opacity-60"
    >
      <RefreshCw className={`size-4 shrink-0 ${checking ? "animate-spin" : ""}`} />
      {t(check ? "approvals.hash.again" : "approvals.hash.check")}
    </button>
  );
  return (
    <div
      className={`grid gap-1 rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere] ${found ? "border-2 border-[#b42318]/50 bg-hold" : "border border-line bg-paper"}`}
      data-testid="card-hash"
      data-state={check?.state ?? "unchecked"}
      role={found ? "alert" : undefined}
    >
      <p className="flex flex-wrap items-center gap-2 font-semibold">
        {found || check?.state === "unreachable" ? <AlertTriangle className="size-4 shrink-0" /> : <Search className="size-4 shrink-0" />}
        {!check
          ? t("approvals.hash.none")
          : found
            ? t("approvals.hash.found", { no: nos })
            : check.state === "none"
              ? t("approvals.hash.clear", { no: nos })
              : check.state === "no_number"
                ? t("approvals.hash.noNumber")
                : t("approvals.hash.unreachable")}
      </p>
      {own.length ? (
        <ul className="grid gap-0.5" data-testid="card-hash-docs">
          {own.map((d) => (
            <li key={`${d.typeName}-${d.number}`}>{t("approvals.hash.doc", { type: d.typeName, number: String(d.number), date: fmtDate(d.date), account: d.accountName })}</li>
          ))}
        </ul>
      ) : null}
      {others.length ? (
        <p className="text-xs text-muted" data-testid="card-hash-others">
          {t("approvals.hash.other")}: {others.map((d) => `${d.typeName} ${d.number} · ${d.accountName}`).join(" ; ")}
        </p>
      ) : null}
      {check?.capped ? <p className="text-xs font-semibold">{t("approvals.hash.capped")}</p> : null}
      {check?.state === "unreachable" && check.note ? <p className="text-xs text-muted">{check.note}</p> : null}
      {check ? (
        <p className="text-xs text-muted">
          {t("approvals.hash.at", { when: plantTime(check.at), by: check.by })}
          {gate === "stale" ? ` · ${t("approvals.hash.stale")}` : ""}
        </p>
      ) : null}
      {checking ? (
        <p className="text-xs font-semibold" role="status" data-testid="card-hash-waiting">
          {t("approvals.hash.checking")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {check?.state === "no_number" ? null : checkButton}
        {found ? (
          <button
            type="button"
            disabled={busy}
            onClick={onRejectDuplicate}
            data-testid="card-hash-reject"
            className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            <X className="size-4" />
            {t("approvals.existing.reject")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
