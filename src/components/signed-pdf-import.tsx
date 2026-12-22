/**
 * "קליטת תעודות חתומות מ־PDF" (הבעלים 7.12): קובץ אחד עם כל התעודות שנחתמו → כל עמוד מזוהה (QR, אחרת מספר מודפס, אחרת ביד) →
 * מסך בדיקה (שורה לתעודה, תמונה קטנה, מקור ההתאמה, סימון) → בקליטה כל תעודה נשלחת בנפרד ל־receiveSignedNote הקיים, עם העמודים
 * שלה כ־PDF. כל תעודה הכל־או־כלום משלה; בסוף רשימה של מה נקלט ומה לא ולמה. כללים: rules/signed-import.ts.
 */
import { CheckCircle2, FileUp, X, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BarButton, TextInput } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { receiveSignedNote } from "@/lib/mes/api";
import { signedImportFind, signedImportLookup } from "@/lib/mes/api/signed-import";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { groupPages, lookupKeys, MAX_IMPORT_PAGES, pageKey, pickNote, reviewRows, settleRows, summarize, type ReviewRow } from "@/lib/mes/rules/signed-import";

type Stage = "pick" | "reading" | "review" | "working" | "done";
type Outcome = { key: string; ok: boolean; message: string };

export function SignedPdfImport({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const bytesRef = useRef<ArrayBuffer | null>(null);
  const [stage, setStage] = useState<Stage>("pick");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [error, setError] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [fileName, setFileName] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && stage !== "working") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, stage]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError("");
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
      setError(t("sip.notPdf"));
      return;
    }
    setFileName(file.name);
    setStage("reading");
    try {
      const bytes = await file.arrayBuffer();
      bytesRef.current = bytes;
      const { readSignedPdf } = await import("@/lib/signed-pdf");
      const pages = await readSignedPdf(bytes, (done, total) => setProgress({ done, total }));
      setThumbs(pages.map((p) => p.thumb));
      const groups = groupPages(pages.map(pageKey));
      const res = await signedImportLookup({ data: lookupKeys(groups) });
      if (!res.ok) throw new Error(res.error);
      setRows(reviewRows(groups, res.data));
      setStage("review");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const many = /^too-many:(\d+)$/.exec(msg);
      setError(many ? t("sip.tooMany", { n: many[1]!, max: String(MAX_IMPORT_PAGES) }) : t("sip.readFail", { why: msg }));
      setStage("pick");
    }
  }

  async function run() {
    const chosen = rows.filter((r) => r.checked && r.note);
    if (!chosen.length || !bytesRef.current) return;
    setStage("working");
    setProgress({ done: 0, total: chosen.length });
    const { loadSource, pagesPdf } = await import("@/lib/signed-pdf");
    const src = await loadSource(bytesRef.current);
    const out: Outcome[] = [];
    for (const [i, row] of chosen.entries()) {
      const note = row.note!;
      const label = docLabel(note.docNo);
      try {
        const data = await pagesPdf(src, row.pages);
        // אותו מסלול כמו "קליטת חתומה": סטטוס, לוג, Blob ונעילה — כל תעודה בנפרד, הכל או כלום
        const res = await receiveSignedNote({ data: { id: note.id, name: `${label.replace("/", "-")}-חתומה.pdf`, mime: "application/pdf", data } });
        out.push({ key: row.key, ok: res.ok, message: res.ok ? t("sip.resultOk") : res.error });
      } catch (e) {
        out.push({ key: row.key, ok: false, message: e instanceof Error ? e.message : String(e) });
      }
      setProgress({ done: i + 1, total: chosen.length });
    }
    setOutcomes(out);
    setStage("done");
    onDone();
  }

  async function findFor(key: string, query: string) {
    const q = query.trim();
    if (!q) return;
    const res = await signedImportFind({ data: { query: q } });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.data) {
      setError(t("sip.findNone", { q }));
      return;
    }
    setError("");
    setRows((cur) => pickNote(cur, key, res.data!));
  }

  const toggle = (key: string) => setRows((cur) => settleRows(cur.map((r) => (r.key === key ? { ...r, checked: !r.checked } : r)), true));
  const sum = summarize(rows);
  const rowNo = (key: string) => String(rows.findIndex((r) => r.key === key) + 1);

  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-3" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="sip-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="sip-title" className="text-lg font-bold">
            {t("sip.button")}
            {fileName ? <span className="block text-sm font-normal text-muted">{fileName}</span> : null}
          </h2>
          <button type="button" aria-label={t("sip.close")} disabled={stage === "working"} className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose}>
            <X className="size-5" />
          </button>
        </header>
        <div className="grid gap-3 overflow-y-auto px-4 py-3">
          {stage === "pick" ? (
            <>
              <p className="text-sm text-muted">{t("sip.intro")}</p>
              <input ref={fileRef} type="file" accept="application/pdf" className="hidden" data-testid="sip-file" onChange={(e) => void onFile(e.target.files?.[0])} />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex min-h-20 items-center gap-3 rounded-xl border-2 border-action/40 bg-card px-4 text-start hover:border-action hover:bg-action/5"
              >
                <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-action-tint text-action-ink">
                  <FileUp className="size-6" />
                </span>
                <span className="font-semibold">{t("sip.pick")}</span>
              </button>
            </>
          ) : null}
          {stage === "reading" || stage === "working" ? (
            <p className="rounded-lg bg-paper px-3 py-6 text-center text-sm" role="status">
              {t(stage === "reading" ? "sip.reading" : "sip.working", { done: String(progress.done), total: String(progress.total || "…") })}
            </p>
          ) : null}
          {stage === "review" || stage === "done" ? (
            <>
              {stage === "review" ? (
                <p className="text-sm font-semibold" data-testid="sip-summary">
                  {t("sip.summary", { attached: String(sum.attached), refused: String(sum.refused), manual: String(sum.manual) })}
                </p>
              ) : (
                <p className="rounded-lg bg-run/40 px-3 py-2 text-sm font-semibold" role="status" data-testid="sip-done">
                  {t("sip.done", { ok: String(outcomes.filter((o) => o.ok).length), total: String(outcomes.length) })}
                </p>
              )}
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full text-sm">
                  <thead className="bg-paper text-start">
                    <tr>
                      <th className="px-2 py-2">{t("sip.col.pick")}</th>
                      <th className="px-2 py-2">{t("sip.col.page")}</th>
                      <th className="px-2 py-2">{t("sip.col.doc")}</th>
                      <th className="px-2 py-2">{t("sip.col.customer")}</th>
                      <th className="px-2 py-2">{t("sip.col.source")}</th>
                      <th className="px-2 py-2">{t("sip.col.state")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const outcome = outcomes.find((o) => o.key === row.key);
                      const can = row.refusal === "" && Boolean(row.note);
                      return (
                        <tr key={row.key} data-row={row.key} className="border-t border-line align-top">
                          <td className="px-2 py-2">
                            <input
                              type="checkbox"
                              className="size-5"
                              aria-label={`${t("sip.col.pick")} ${row.note ? docLabel(row.note.docNo) : rowNo(row.key)}`}
                              checked={row.checked}
                              disabled={!can || stage !== "review"}
                              onChange={() => toggle(row.key)}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <div className="flex gap-1">
                              {row.pages.map((p) =>
                                thumbs[p - 1] ? <img key={p} src={thumbs[p - 1]} alt={t("sip.thumb", { n: String(p) })} className="h-20 w-auto rounded border border-line bg-paper" /> : null,
                              )}
                            </div>
                            <span className="text-xs text-muted">{t("sip.pages", { list: row.pages.join(", ") })}</span>
                          </td>
                          <td className="px-2 py-2 font-semibold">
                            {row.note ? (
                              <bdi dir="ltr">{docLabel(row.note.docNo)}</bdi>
                            ) : stage === "review" ? (
                              <ManualPick onFind={(q) => void findFor(row.key, q)} />
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-2 py-2">{row.note?.customer ?? ""}</td>
                          <td className="px-2 py-2">{t(`sip.src.${row.source}`)}</td>
                          <td className="px-2 py-2" data-state={outcome ? (outcome.ok ? "ok" : "failed") : row.refusal || "ok"}>
                            {outcome ? (
                              <span className={`inline-flex items-center gap-1 ${outcome.ok ? "text-ink" : "text-[#b42318]"}`}>
                                {outcome.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
                                {outcome.message}
                              </span>
                            ) : row.refusal ? (
                              <span className={row.refusal === "unknown" ? "text-muted" : "text-[#b42318]"}>{t(`sip.ref.${row.refusal}`, { row: row.duplicateOf ? rowNo(row.duplicateOf) : "" })}</span>
                            ) : (
                              t("sip.ok")
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2 text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {stage === "review" ? (
            <BarButton disabled={sum.attached === 0} onClick={() => void run()}>
              {t("sip.confirm", { n: String(sum.attached) })}
            </BarButton>
          ) : null}
          {stage === "review" || stage === "done" ? (
            <BarButton
              tone="ghost"
              onClick={() => {
                setRows([]);
                setOutcomes([]);
                setThumbs([]);
                setFileName("");
                setStage("pick");
              }}
            >
              {t("sip.another")}
            </BarButton>
          ) : null}
          <BarButton tone="ghost" disabled={stage === "working"} onClick={onClose}>
            {t("sip.close")}
          </BarButton>
        </footer>
      </section>
    </div>
  );
}

function ManualPick({ onFind }: { onFind: (q: string) => void }) {
  const { t } = useT();
  const [q, setQ] = useState("");
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        onFind(q);
      }}
    >
      <div className="w-44">
        <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("sip.manualPlaceholder")} aria-label={t("sip.manualPlaceholder")} dir="ltr" />
      </div>
      <BarButton tone="ghost" type="submit">
        {t("sip.find")}
      </BarButton>
    </form>
  );
}
