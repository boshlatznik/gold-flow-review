/**
 * פנטונים בתחנת ההדפסה ובמחסן הצבע: שתי הפורמולות זו ליד זו (רשמית לעיון, שלנו לשימוש), היתרה, סימון כשאותו פנטון
 * בעבודה אחרת בתחנה, צילום / הקלדה של כל אחת מהן — הרשמית מדף בספר, שלנו מכתב יד (נשמרת רק אחרי אישור),
 * ושאלת "כמה קילו חזר" בסיום.
 */
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { readPantonePhoto, savePantoneUsage, setOurFormula, type JobPantone, type PantoneCard } from "@/lib/mes/api";
import { fmtDate } from "@/lib/mes/rules/dates";
import { partsToPct, formulaProblem, PANTONE_BASES, type FormulaLine } from "@/lib/mes/rules/pantone";
import { useT } from "@/lib/i18n";



/** פורמולה: בסיסים ואחוזים */
export function FormulaView({ title, lines, tone = "plain", empty }: { title: string; lines: FormulaLine[]; tone?: "plain" | "use"; empty: string }) {
  return (
    <div className={`rounded-md border px-2 py-1.5 ${tone === "use" ? "border-action bg-action/5" : "border-line bg-paper"}`}>
      <p className="text-xs font-semibold text-muted">{title}</p>
      {lines.length ? (
        <ul className="mt-0.5 grid gap-0.5 text-sm">
          {lines.map((l) => (
            <li key={`${l.base}-${l.pct}`} className="flex justify-between gap-2">
              <bdi dir="ltr">{l.base}</bdi>
              <span className="font-semibold tabular-nums">{l.pct}%</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{empty}</p>
      )}
    </div>
  );
}

/**
 * עריכת פורמולה: שורות בסיס + כמות, סכום חי. בחירה בין אחוזים (אישור רק כשהסכום 100) למשקל (בעלים 9.11: מה ששקלו נשמר כאחוזים, בכל יחידה).
 * מעבר ממשקל לאחוזים מחליף את המספרים באחוזים שיצאו; אחוזים למשקל נשארים, היחס אותו יחס.
 */
export function FormulaEditor({ initial, note, onCancel, onSave, saveLabel }: { initial: FormulaLine[]; note?: string; onCancel: () => void; onSave: (lines: FormulaLine[]) => void | Promise<void>; saveLabel?: string }) {
  const { t, server } = useT();
  const [rows, setRows] = useState<{ base: string; pct: string }[]>(() => (initial.length ? initial.map((l) => ({ base: l.base, pct: String(l.pct) })) : [{ base: "", pct: "" }]));
  const [byWeight, setByWeight] = useState(false);
  const filled = rows.filter((r) => r.base.trim() || r.pct.trim());
  const amounts = filled.map((r) => ({ base: r.base.trim(), parts: Number(r.pct) }));
  const incomplete = amounts.some((l) => !l.base || !(l.parts > 0));
  const lines = byWeight ? partsToPct(amounts) : amounts.map((l) => ({ base: l.base, pct: l.parts }));
  const problem = byWeight && incomplete ? "בכל שורה צריך בסיס ומשקל" : formulaProblem(lines);
  const started = filled.length > 0;
  const sum = Math.round(amounts.reduce((s, l) => s + (Number.isFinite(l.parts) ? l.parts : 0), 0) * 100) / 100;
  const shareOf = (raw: string) => {
    const n = Number(raw);
    return byWeight && n > 0 && sum > 0 ? `${Math.round((n / sum) * 10000) / 100}%` : "";
  };
  const mode = (weight: boolean) => {
    if (weight === byWeight) return;
    // ממשקל לאחוזים: מה ששקלו הופך לאחוזים. שורה חסרה נשארת כמו שהיא
    if (!weight && !incomplete && lines.length === filled.length) {
      let next = 0;
      setRows(rows.map((r) => (r.base.trim() || r.pct.trim() ? { ...r, pct: String(lines[next++]!.pct) } : r)));
    }
    setByWeight(weight);
  };
  return (
    <div className="grid gap-2">
      {note ? <p className="rounded-md bg-setup/60 px-2 py-1 text-sm">{note}</p> : null}
      <datalist id="pantone-bases">
        {PANTONE_BASES.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>
      <div className="grid grid-cols-2 gap-1" role="group" aria-label={t("pt.enterBy")}>
        {[false, true].map((weight) => (
          <button key={String(weight)} type="button" aria-pressed={byWeight === weight} onClick={() => mode(weight)} className={`h-10 rounded-md border text-sm font-semibold ${byWeight === weight ? "border-action bg-action text-title" : "border-line bg-card hover:bg-paper"}`}>
            {t(weight ? "pt.byWeight" : "pt.byPct")}
          </button>
        ))}
      </div>
      {rows.map((r, i) => (
        <div key={i} className={`grid gap-1 ${byWeight ? "grid-cols-[1fr_5.5rem_4rem_2rem]" : "grid-cols-[1fr_5.5rem_2rem]"}`}>
          <input
            className="h-10 rounded-md border border-line bg-card px-2"
            dir="ltr"
            list="pantone-bases"
            aria-label={t("pt.base", { n: i + 1 })}
            value={r.base}
            onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, base: e.target.value } : x)))}
          />
          <input
            className="h-10 rounded-md border border-line bg-card px-2 text-left"
            inputMode="decimal"
            aria-label={t(byWeight ? "pt.weight" : "pt.pct", { n: i + 1 })}
            value={r.pct}
            onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))}
          />
          {byWeight ? <span className="self-center text-left text-sm tabular-nums text-muted">{shareOf(r.pct)}</span> : null}
          <button type="button" aria-label={t("pt.removeRow")} className="text-muted" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <div className="flex items-center justify-between text-sm">
        <button type="button" className="font-semibold text-action-ink" onClick={() => setRows((cur) => [...cur, { base: "", pct: "" }])}>
          {t("pt.addBase")}
        </button>
        <span className={byWeight || sum === 100 || !started ? "font-semibold text-muted" : "font-semibold text-hold-ink"}>{t(byWeight ? "pt.totalWeight" : "pt.total", { n: sum })}</span>
      </div>
      {problem && started ? <p className="text-sm text-hold-ink">{server(problem)}</p> : null}
      <div className="flex gap-2">
        <BarButton disabled={Boolean(problem)} onClick={() => void onSave(lines)}>
          {saveLabel ?? t("pt.approve")}
        </BarButton>
        <BarButton tone="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </BarButton>
      </div>
    </div>
  );
}

/**
 * קילו: מקלידים מספר או לוחצים − / + (חצי קילו). ביציאה מהשדה — מעוגל לחצי הקרוב (יתרה בחצאים).
 */
export function KgInput({ value, onChange, label }: { value: number; onChange: (kg: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setText(String(value));
  }
  const commit = (raw: string) => {
    const n = Number(raw.replace(",", "."));
    const kg = Number.isFinite(n) && n > 0 ? Math.round(n * 2) / 2 : 0;
    onChange(kg);
    setText(String(kg));
  };
  return (
    <span className="flex items-center gap-1" dir="ltr">
      <button type="button" aria-label={`− ${label}`} className="size-10 rounded-md border border-line text-lg" onClick={() => onChange(Math.max(0, value - 0.5))}>
        −
      </button>
      <input
        aria-label={label}
        inputMode="decimal"
        className="h-10 w-20 rounded-md border border-line bg-card text-center text-lg font-bold tabular-nums"
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(e.currentTarget.value);
        }}
      />
      <button type="button" aria-label={`+ ${label}`} className="size-10 rounded-md border border-line text-lg" onClick={() => onChange(value + 0.5)}>
        +
      </button>
    </span>
  );
}

/** תמונה מהטלפון / מצלמה → JPEG מוקטן (עד 1600 פיקסלים) ב־base64 */
async function photoBase64(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("התמונה לא נפתחה"));
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.85);
    return data.slice(data.indexOf(",") + 1);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * צילום פורמולה — דף מהספר או כתב יד: נקרא ב־xAI ונפתח לעריכה ואישור (לא נשמר לבד).
 * expect — הפנטון שהפורמולה תישמר לו; פנטון אחר בצילום — אזהרה.
 */
export function PhotoRead({ text, expect, disabled, onRead, onNote }: { text: string; expect: string; disabled?: boolean; onRead: (lines: FormulaLine[], note: string) => void; onNote: (t: string) => void }) {
  const { t, server, num } = useT();
  const [busy, setBusy] = useState(false);
  async function read(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const res = await readPantonePhoto({ data: { image: await photoBase64(file), mime: "image/jpeg" } });
      if (!res.ok) return onNote(server(res.error));
      const other = res.data.label && res.data.label.replace(/\s/g, "") !== expect.replace(/\s/g, "");
      onRead(
        res.data.bases,
        t("pt.readNote", { label: res.data.label ? ` (${t("pt.pantone", { label: res.data.label })})` : "" }) +
          // מה שכתוב בצילום, בחלקים (10 · 20 · 1000) — הטופס באחוזים
          (res.data.parts.length ? ` ${t("pt.readParts", { list: res.data.parts.map((p) => `${p.base} ${num(p.parts)}`).join(" · ") })}` : "") +
          (other ? t("pt.readOther", { label: expect }) : "") +
          (res.data.problem ? ` ${server(res.data.problem)}.` : ""),
      );
    } catch {
      onNote(t("pt.readFail"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className={`inline-flex min-h-9 cursor-pointer items-center rounded-md border border-line bg-card px-2 text-sm font-semibold text-action-ink ${disabled || busy ? "opacity-50" : ""}`}>
      {busy ? t("pt.reading") : text}
      <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={disabled || busy} onChange={(e) => void read(e.target.files?.[0])} />
    </label>
  );
}

/** פנטונים של הפקע בתחנת ההדפסה */
export function PantoneBox({ woId, items, onChanged, onNote, sheets = 0 }: { woId: string; items: JobPantone[]; onChanged: () => void; onNote: (t: string) => void; sheets?: number }) {
  const { t, server, num } = useT();
  const kg = (n: number) => t("pt.kg", { n: num(n) });
  const [edit, setEdit] = useState<{ kind: "official" | "ours"; label: string; lines: FormulaLine[]; note: string } | null>(null);
  /** הערכת צריכה: הפנטון שהשדה שלו פתוח, והערך המוקלד */
  const [usage, setUsage] = useState<{ label: string; text: string } | null>(null);
  if (!items.length) return null;

  async function saveUsage(label: string, text: string) {
    const kg = Number(text.replace(",", "."));
    const res = await savePantoneUsage({ data: { woId, label, kgPer1000: kg } });
    if (!res.ok) return onNote(server(res.error));
    setUsage(null);
    onNote(t("pt.usageSaved", { label }));
    onChanged();
  }

  async function save(lines: FormulaLine[]) {
    if (!edit) return;
    const res = await setOurFormula({ data: { woId, label: edit.label, bases: lines, kind: edit.kind } });
    if (!res.ok) return onNote(server(res.error));
    setEdit(null);
    onNote(edit.kind === "official" ? t("pt.savedOfficial", { label: edit.label }) : t("pt.saved", { label: edit.label }));
    onChanged();
  }

  return (
    <div className="grid gap-2 border-b border-line bg-card px-3 py-2" aria-label={t("pt.box")}>
      {items.map((p) => (
        <div key={p.label} className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-base font-bold">{t("pt.pantone", { label: p.label })}</span>
            <span className="rounded bg-wait px-1.5 text-sm font-semibold">{t("pt.inStock", { kg: kg(p.card?.balanceKg ?? 0) })}</span>
            {p.card?.lastWoNo ? (
              <span className="text-xs text-muted">{t("pt.lastUse", { date: p.card.lastUsedAt ? fmtDate(p.card.lastUsedAt) : "", no: p.card.lastWoNo })}</span>
            ) : null}
          </div>
          {p.kgPer1000 === null || usage?.label === p.label ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border-2 border-setup bg-setup/20 px-2 py-1.5" role="alert" aria-label={t("pt.usageAsk", { label: p.label })}>
              <span className="text-sm font-semibold">{t("pt.usageAsk", { label: p.label })}</span>
              <input
                aria-label={t("pt.usageKg")}
                inputMode="decimal"
                className="h-10 w-20 rounded-md border border-line bg-card text-center font-bold"
                dir="ltr"
                value={usage?.label === p.label ? usage.text : ""}
                onChange={(e) => setUsage({ label: p.label, text: e.target.value })}
              />
              <span className="text-sm">{t("pt.usageUnit")}</span>
              <BarButton disabled={!(Number((usage?.label === p.label ? usage.text : "").replace(",", ".")) > 0)} onClick={() => void saveUsage(p.label, usage?.text ?? "")}>
                {t("pt.usageSave")}
              </BarButton>
            </div>
          ) : (
            <p className="text-sm">
              <span className="font-semibold">{t("pt.usage", { kg: num(p.kgPer1000) })}</span>
              {sheets > 0 ? <span className="text-muted"> · {t("pt.usageJob", { sheets: num(sheets), kg: num(Math.round(((p.kgPer1000 * sheets) / 1000) * 10) / 10) })}</span> : null}
              <button type="button" className="ms-2 font-semibold text-action-ink" onClick={() => setUsage({ label: p.label, text: String(p.kgPer1000) })}>
                {t("pt.usageEdit")}
              </button>
            </p>
          )}
          {p.sharedWith.length ? (
            <p className="rounded-md border border-hold-ink/40 bg-[#fde2e2] px-2 py-1 text-sm font-semibold text-hold-ink" role="alert">
              {t("pt.shared", { others: p.sharedWith.map((x) => x.woNo).join(", ") })}
            </p>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <FormulaView title={t("pt.official")} lines={p.card?.official ?? []} empty={t("pt.noOfficial")} />
            <FormulaView
              title={t("pt.ours") + (p.card?.oursWoNo ? t("pt.oursFrom", { no: p.card.oursWoNo, by: p.card.oursBy ? `, ${p.card.oursBy}` : "" }) : "") + (p.card?.corrected ? t("pt.corrected") : "")}
              lines={p.card?.ours ?? []}
              tone="use"
              empty={t("pt.noOurs")}
            />
          </div>
          <div className="grid gap-1.5 text-sm sm:grid-cols-2">
            {(["official", "ours"] as const).map((kind) => (
              <div key={kind} className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-muted">{kind === "official" ? t("pt.fromBook") : t("pt.fromUs")}</span>
                <PhotoRead text={t("pt.photoShort")} expect={p.label} onNote={onNote} onRead={(lines, note) => setEdit({ kind, label: p.label, lines, note })} />
                <button
                  type="button"
                  className="inline-flex min-h-9 items-center rounded-md border border-line bg-card px-2 font-semibold text-action-ink"
                  onClick={() => setEdit({ kind, label: p.label, lines: kind === "official" ? (p.card?.official ?? []) : p.card?.ours.length ? p.card.ours : (p.card?.official ?? []), note: "" })}
                >
                  {t("pt.typeShort")}
                </button>
              </div>
            ))}
          </div>
        </div>
      ))}
      {edit ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label={edit.kind === "official" ? t("pt.officialTitle", { label: edit.label }) : t("pt.oursTitle", { label: edit.label })}>
          <div className="grid w-full max-w-md gap-2 rounded-xl border border-line bg-card p-4">
            <h2 className="text-lg font-bold">{edit.kind === "official" ? t("pt.officialTitle", { label: edit.label }) : t("pt.oursTitle", { label: edit.label })}</h2>
            <FormulaEditor initial={edit.lines} note={edit.note} onCancel={() => setEdit(null)} onSave={save} saveLabel={edit.kind === "official" ? t("pt.approveOfficial") : undefined} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** בסיום עבודה עם פנטון: כמה קילו חזר למחסן (חצאים), ואם נלקחה היתרה שהייתה */
export function PantoneReturnDialog({ items, onCancel, onConfirm }: { items: JobPantone[]; onCancel: () => void; onConfirm: (rows: { label: string; kg: number; took: boolean }[]) => void | Promise<void> }) {
  const { t, num } = useT();
  const kg = (n: number) => t("pt.kg", { n: num(n) });
  const [rows, setRows] = useState(() => items.map((p) => ({ label: p.label, kg: 0, took: (p.card?.balanceKg ?? 0) > 0, had: p.card?.balanceKg ?? 0 })));
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label={t("pt.dialog")}>
      <div className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-bold">{t("pt.returnTitle")}</h2>
        <p className="text-sm text-muted">{t("pt.returnNote")}</p>
        {rows.map((r, i) => (
          <div key={r.label} className="grid gap-1 rounded-md border border-line p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">{t("pt.pantone", { label: r.label })}</span>
              <KgInput label={t("pt.kgOf", { label: r.label })} value={r.kg} onChange={(kg) => set(i, { kg })} />
            </div>
            {r.had > 0 ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={r.took} onChange={(e) => set(i, { took: e.target.checked })} />
                {t("pt.took", { kg: kg(r.had) })}
              </label>
            ) : null}
            <p className="text-xs text-muted">{t("pt.after", { kg: kg((r.took ? 0 : r.had) + r.kg) })}</p>
          </div>
        ))}
        <div className="flex gap-2">
          <BarButton
            disabled={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                try {
                  await onConfirm(rows.map(({ label, kg: k, took }) => ({ label, kg: k, took })));
                } finally {
                  setBusy(false);
                }
              })()
            }
          >
            {t("pt.confirm")}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
            {t("common.cancel")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}

export type { PantoneCard };
