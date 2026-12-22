/**
 * בסידור היום, לכל משאית: תיאום עם הלקוחות (בעלים 10.11). לכל תחנה שליחה ב־WhatsApp או במייל, בלחיצה מהמשרד,
 * ומה הלקוח ענה. תשובה מסמנת את היום לחישוב חוזר, ולכן היא נכנסת לאישור.
 */
import { useState } from "react";
import { createStopConfirm, type StopConfirmState } from "@/lib/mes/api";
import { fmtTime } from "@/lib/mes/rules/dates";
import { clockText } from "@/lib/mes/rules/receiving-hours";
import { confirmMail, confirmMessage } from "@/lib/mes/rules/stop-confirm";
import { whatsappLink } from "@/lib/mes/rules/sign-link";

const BTN = "min-h-11 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50";

export type ConfirmItem = { kind: "order" | "delivery"; id: string; label: string; customer: string; eta: string };

function stateText(c: StopConfirmState | undefined): { text: string; tone: string } {
  if (!c) return { text: "לא נשלח", tone: "text-muted" };
  const hours = c.fromMinute !== null && c.toMinute !== null ? ` · ${clockText(c.fromMinute)}–${clockText(c.toMinute)}` : "";
  if (c.answer === "confirm") return { text: `אישר${hours}`, tone: "text-ok-ink" };
  if (c.answer === "change") return { text: `ביקש שינוי${hours}${c.note ? ` · ${c.note}` : ""}`, tone: "text-late-ink" };
  if (c.answer === "decline") return { text: `לא ביום הזה${c.note ? ` · ${c.note}` : ""}`, tone: "text-late-ink" };
  return { text: `נשלח ב${c.sentVia === "mail" ? "מייל" : "־WhatsApp"}, עוד לא ענה`, tone: "text-muted" };
}

export function StopConfirmBox({ day, items, confirms, onChange }: { day: string; items: ConfirmItem[]; confirms: StopConfirmState[]; onChange: () => Promise<void> }) {
  const [error, setError] = useState("");
  const [fallback, setFallback] = useState("");
  if (items.length === 0) return null;
  const answered = items.filter((i) => confirms.some((c) => c.kind === i.kind && c.id === i.id && c.answer)).length;
  const send = async (item: ConfirmItem, via: "whatsapp" | "mail") => {
    setError("");
    setFallback("");
    const r = await createStopConfirm({ data: { kind: item.kind, id: item.id, day, via } });
    if (!r.ok) return setError(r.error);
    const url = `${window.location.origin}/c/${r.data.token}`;
    const input = { label: r.data.defaults.label, day, around: item.eta ? fmtTime(item.eta) : "", url };
    const target = via === "mail" ? confirmMail(r.data.defaults.mails, input) : whatsappLink(r.data.defaults.phone, confirmMessage(input));
    // חלון שנחסם: הקישור נשאר על המסך ללחיצה
    if (!window.open(target, "_blank")) setFallback(target);
    await onChange();
  };
  return (
    <div className="grid gap-2 rounded-lg border border-line p-3 text-sm" role="group" aria-label="תיאום עם הלקוחות">
      <b>
        תיאום עם הלקוחות · ענו {answered} מתוך {items.length}
      </b>
      {items.map((item) => {
        const c = confirms.find((x) => x.kind === item.kind && x.id === item.id);
        const s = stateText(c);
        return (
          <div key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <span className="min-w-0">
              <b>{item.customer}</b> · {item.label}
              <span className={`block text-xs font-semibold ${s.tone}`}>{s.text}</span>
              {c?.contact || c?.phone ? <span className="block text-xs text-muted">{[c.contact, c.phone].filter(Boolean).join(" · ")}</span> : null}
            </span>
            <span className="flex gap-2">
              <button type="button" className={BTN} onClick={() => void send(item, "whatsapp")} aria-label={`תיאום ב־WhatsApp עם ${item.customer}`}>WhatsApp</button>
              <button type="button" className={BTN} onClick={() => void send(item, "mail")} aria-label={`תיאום במייל עם ${item.customer}`}>מייל</button>
            </span>
          </div>
        );
      })}
      {fallback ? (
        <a className="font-semibold text-action-ink" href={fallback} target="_blank" rel="noreferrer">
          פתיחת ההודעה
        </a>
      ) : null}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
    </div>
  );
}
