/**
 * Order intake that learns, stage C part 3 (design §5), for the owner only: the switch of "the cheapest model that is good enough"
 * (off / shadow / on), what the rule chose per format beside the model that reads the format today, and "evaluate now" on stored
 * orders (capped on the server). The server checks that the user is the owner; here it is only shown.
 * Logic: ai/model-choice.ts, ai/model-choice.server.ts, ai/model-reeval.server.ts
 */
import { useEffect, useState } from "react";
import { Coins } from "lucide-react";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";
import { intakeModelChoice } from "@/lib/mes/api";

type Mode = "off" | "shadow" | "on";
type Row = { formatKey: string; label: string; todayModel: string; model: string; orders: number; costUsd: number | null; ms: number | null; wasCostUsd: number | null; at: string };
type State = { mode: Mode; target: number; formats: Row[]; evaluated: { examples: number; calls: number; why: string } | null };

/** dollars per read, 4 digits; unknown is "?" (never 0) */
const usd = (v: number | null) => (v === null ? "?" : `$${v.toFixed(4)}`);

export function IntakeModelPanel() {
  const { t } = useT();
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void intakeModelChoice({ data: {} }).then((r) => (r.ok ? setState(r.data) : undefined));
  }, []);

  async function send(input: { mode?: Mode; evaluate?: boolean }) {
    setBusy(true);
    setError("");
    const res = await intakeModelChoice({ data: input });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setState(res.data);
  }

  if (!state) return null;
  const chosen = state.formats.filter((f) => f.model);
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" data-testid="intake-model-panel">
      <p className="flex items-center gap-2 font-semibold">
        <Coins className="size-4" aria-hidden />
        {t("modelChoice.title")}
      </p>
      <div className="flex flex-wrap gap-2" data-testid="intake-model-mode" data-mode={state.mode}>
        {(["off", "shadow", "on"] as const).map((m) => (
          <BarButton key={m} tone={state.mode === m ? "action" : "ghost"} disabled={busy || state.mode === m} onClick={() => void send({ mode: m })}>
            {t(m === "off" ? "triage.off" : m === "shadow" ? "triage.shadow" : "modelChoice.on")}
          </BarButton>
        ))}
        {state.mode !== "off" ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => void send({ evaluate: true })}>
            {t("modelChoice.evaluate")}
          </BarButton>
        ) : null}
      </div>
      <p className="text-xs text-muted">{t("modelChoice.hint", { target: state.target })}</p>
      {state.evaluated ? (
        <p className="text-xs" data-testid="intake-model-evaluated">
          {t("modelChoice.evaluated", { examples: state.evaluated.examples, calls: state.evaluated.calls })}
        </p>
      ) : null}
      {chosen.length ? (
        <ul className="flex flex-col gap-0.5 text-xs" data-testid="intake-model-formats">
          {chosen.map((f) => (
            <li key={f.formatKey} className="break-words">
              <span className="font-semibold">{f.label || f.formatKey}</span>
              {" · "}
              <bdi dir="ltr">{f.model}</bdi>
              {" · "}
              {t("modelChoice.row", { orders: f.orders, cost: usd(f.costUsd), today: f.todayModel || "—", was: usd(f.wasCostUsd) })}
            </li>
          ))}
        </ul>
      ) : state.mode !== "off" ? (
        <p className="text-xs text-muted">{t("modelChoice.none")}</p>
      ) : null}
      {error ? (
        <p className="text-sm text-[#9f1239]" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
