/**
 * Order intake that learns, stage C (docs/specs/intake-learning-build.md §5), for the owner only: the switch of the customer's item
 * memory (off / shadow / on) and the entries the office corrected (one correction flags an entry, a second one stops it).
 * The server checks that the user is the owner; here it is only shown. Logic: mail/item-memory.server.ts, rules/intake-item-memory.ts
 */
import { useEffect, useState } from "react";
import { Brain } from "lucide-react";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";
import { intakeItemMemory } from "@/lib/mes/api";

type Mode = "off" | "shadow" | "on";
type Entry = { kind: "code" | "desc"; customer: string; customerCode: string; description: string; itemCode: string; seen: number; contradicted: number; lastSeen: string };

export function IntakeMemoryPanel() {
  const { t } = useT();
  const [mode, setMode] = useState<Mode | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void intakeItemMemory({ data: {} }).then((r) => {
      if (!r.ok) return;
      setMode(r.data.mode);
      setEntries(r.data.contradicted);
    });
  }, []);

  async function pick(next: Mode) {
    setBusy(true);
    setError("");
    const res = await intakeItemMemory({ data: { mode: next } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setMode(res.data.mode);
    setEntries(res.data.contradicted);
  }

  if (!mode) return null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" data-testid="intake-memory-panel">
      <p className="flex items-center gap-2 font-semibold">
        <Brain className="size-4" aria-hidden />
        {t("memory.title")}
      </p>
      <div className="flex flex-wrap gap-2" data-testid="intake-memory-mode" data-mode={mode}>
        {(["off", "shadow", "on"] as const).map((m) => (
          <BarButton key={m} tone={mode === m ? "action" : "ghost"} disabled={busy || mode === m} onClick={() => void pick(m)}>
            {t(m === "off" ? "triage.off" : m === "shadow" ? "triage.shadow" : "memory.on")}
          </BarButton>
        ))}
      </div>
      <p className="text-xs text-muted">{t("memory.hint")}</p>
      {entries.length ? (
        <div className="flex flex-col gap-1" data-testid="intake-memory-contradicted">
          <p className="text-xs font-semibold">{t("memory.contradicted")}</p>
          <ul className="flex flex-col gap-0.5 text-xs">
            {entries.map((e, i) => (
              <li key={`${e.customer}-${e.kind}-${e.customerCode}-${e.description}-${i}`} className="break-words">
                <span className="font-semibold">{e.customer}</span>
                {" · "}
                <bdi dir="auto">{e.customerCode || e.description}</bdi>
                {" → "}
                <bdi dir="ltr">{e.itemCode}</bdi>
                {" · "}
                <span className={e.contradicted >= 2 ? "font-semibold text-[#9f1239]" : "text-muted"}>{t(e.contradicted >= 2 ? "memory.stopped" : "memory.flagged")}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-[#9f1239]" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
