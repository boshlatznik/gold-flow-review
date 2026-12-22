import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { listModules, setModule, type ModuleRow } from "@/modules/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

/** ניהול ← מודולים (בעלים): אילו חלקים של המערכת פתוחים במפעל. כבוי = כאילו לא קיים; הנתונים נשמרים */
export function ModulesPanel() {
  const { t, lang } = useT();
  const [rows, setRows] = useState<ModuleRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await listModules();
    if (res.ok) setRows(res.data);
    else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function toggle(m: ModuleRow) {
    setBusy(true);
    const res = await setModule({ data: { id: m.id, enabled: !m.enabled } });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else {
      setError("");
      // התפריט והמסכים מתעדכנים בטעינה הבאה של הדף
      void load();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">חלקים של המערכת שנפתחים לכל מפעל בנפרד. מודול כבוי לא מופיע בתפריט, לא נפתח ולא רץ ברקע — הנתונים שלו נשמרים.</p>
      <Note text={error} />
      {rows?.map((m, i) => (
        <div key={m.id} className="contents">
          {m.kind === "switch" && rows[i - 1]?.kind !== "switch" ? <h3 className="mt-2 font-bold text-title">{t("lx.mod.switches")}</h3> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-card px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <b className="text-title">
              {lang === "en" && m.nameEn ? m.nameEn : m.name}{" "}
              <span className={`ms-1 rounded-full px-2 py-0.5 text-xs ${m.enabled ? "bg-run text-run-ink" : "bg-paper text-muted"}`}>{m.enabled ? "פעיל" : "כבוי"}</span>
            </b>
            <span className="text-sm text-ink">{m.description}</span>
            <span className="text-xs text-muted">
              {m.needs ? t("lx.mod.needs", { list: m.needs }) : ""}
              {m.updatedAt ? `${m.needs ? " · " : ""}${t("lx.mod.updated", { when: fmtDateTime(m.updatedAt) })}${m.updatedBy ? ` · ${m.updatedBy}` : ""}` : ""}
            </span>
          </div>
          <BarButton tone={m.enabled ? "ghost" : "action"} disabled={busy} onClick={() => void toggle(m)}>
            {m.enabled ? "כיבוי" : "הפעלה"}
          </BarButton>
        </div>
        </div>
      ))}
    </div>
  );
}
