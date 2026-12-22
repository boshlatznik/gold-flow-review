/**
 * במסך התעודה: החתימה בוואטסאפ — למי נשלח ומתי, מי פתח, מי חתם ומאיזה מספר (מהיומן wa_sign_events), ושליחה / שליחה חוזרת.
 */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { waSignNoteState } from "@/lib/mes/api";
import { heDateTime } from "@/lib/mes/rules/delivery-status";
import { WaSignSendDialog } from "@/components/wa-sign-send";

type State = { at: string; action: string; who: string; phone: string }[];

export function WaSignNoteBox({ id, open, onChanged }: { id: string; open: boolean; onChanged: () => void }) {
  const { t } = useT();
  const [state, setState] = useState<State | null>(null);
  const [sending, setSending] = useState(false);
  const load = () => void waSignNoteState({ data: { id } }).then((r) => r.ok && setState(r.data));
  useEffect(load, [id]);

  const line = (s: State[number]) => {
    if (s.action === "send") return t("ws.note.send", { who: s.who, phone: s.phone });
    if (s.action === "open") return t("ws.note.open", { who: s.who });
    if (s.action === "sign") return t("ws.note.sign", { who: s.who, phone: s.phone });
    if (s.action === "partial") return t("ws.note.partial");
    if (s.action === "problem") return t("ws.note.problem");
    if (s.action === "revoke") return t("ws.note.revoke");
    return "";
  };
  const rows = (state ?? []).filter((s) => line(s));
  if (!open && !rows.length) return null;
  return (
    <section className="no-print grid gap-2 rounded-xl border border-line bg-card p-4" aria-label={t("ws.note.title")}>
      <h2 className="font-bold">{t("ws.note.title")}</h2>
      {rows.length ? (
        <ul className="grid gap-0.5 text-sm" data-testid="wa-note-state">
          {rows.map((s, i) => (
            <li key={i}>
              <span className="text-muted">{heDateTime(s.at)}</span> · {line(s)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("ws.note.none")}</p>
      )}
      {open ? (
        <button type="button" className="h-11 w-fit rounded-lg border border-line px-3 font-semibold" onClick={() => setSending(true)}>
          {rows.some((r) => r.action === "send") ? t("ws.send.again") : t("ws.send.title")}
        </button>
      ) : null}
      {sending ? (
        <WaSignSendDialog
          ids={[id]}
          onClose={() => setSending(false)}
          onDone={() => {
            load();
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
