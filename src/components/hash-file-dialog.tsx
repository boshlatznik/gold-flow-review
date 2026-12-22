/**
 * תצוגת הקובץ של תעודה אחת לחשבשבת, והורדה לקליטה ידנית (בעלים 25.11: "תבנה תצוגה - ואפשרות הורדה לצורך קליטה ידנית (עריכה ידנית לפני קליטה)").
 * למעלה למה היא מוחזקת (הבדיקה לפני השליחה), אחר כך מה שרק הסוכן יודע, טבלת השדות לפי ה־PRM והרשומה עצמה.
 * הקובץ נבנה בשרת (api/hash-file-preview); כאן רק מוצג. ההורדה — zip אחד, והתעודה לא מסומנת נשלחה.
 * קומפוננטה קלה: בלי hashavshevet.ts ובלי hash-guard.ts.
 */
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { downloadHashFile, previewHashFile, type HashFilePreview } from "@/lib/mes/api";
import { useT, type MessageKey } from "@/lib/i18n";

/** base64 → קובץ להורדה, כמו שהשרת בנה אותו (בית אחר בית) */
function saveBase64(name: string, b64: string, type: string) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function HashFileDialog({ id, docNo, onClose }: { id: string; docNo: string; onClose: () => void }) {
  const { t, server } = useT();
  const [view, setView] = useState<HashFilePreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    let live = true;
    void previewHashFile({ data: { id } }).then((res) => {
      if (!live) return;
      if (res.ok) setView(res.data);
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function download() {
    setBusy(true);
    setMsg("");
    try {
      const res = await downloadHashFile({ data: { id } });
      if (!res.ok) return setMsg(server(res.error));
      saveBase64(res.data.name, res.data.zip, "application/zip");
      setMsg(t("hashFile.downloaded", { name: res.data.name }));
    } finally {
      setBusy(false);
    }
  }

  const rowName = (row: number, name: string) => (name ? t(`hashFile.row.${row}` as MessageKey) : "—");
  const many = (view?.records ?? 0) > 1;

  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="hash-file-title" className="flex max-h-[92vh] w-full max-w-4xl min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="hash-file-title" className="text-lg font-bold">
            {t("hashFile.title", { doc: `\u2066${docNo}\u2069` })}
          </h2>
          <button type="button" aria-label={t("hashFile.close")} className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>

        <div className="grid min-w-0 gap-3 overflow-y-auto px-4 py-3 text-sm">
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {server(error)}
            </p>
          ) : null}
          {!view && !error ? <p className="text-muted">{t("hashFile.loading")}</p> : null}
          {view ? (
            <>
              <div className={`rounded-lg border px-3 py-2 ${view.guard ? "border-[#b42318]/30 bg-hold" : "border-line bg-paper"}`} role={view.guard ? "alert" : undefined} data-testid="hash-file-guard">
                <p className="font-semibold">{t("hashFile.guardTitle")}</p>
                <p className="break-words">{view.guard ? server(view.guard) : t("hashFile.guardNone")}</p>
              </div>
              <p className="text-muted">
                {view.customer} · {t("hashFile.summary", { type: t(view.docType === 135 ? "hashFile.docType135" : "hashFile.docType21"), records: view.records, length: view.length })}
                {view.sent ? ` · ${t("hashFile.sentAlready")}` : ""}
              </p>
              {view.gaps.length ? (
                <div className="rounded-lg border border-[#9a5b12]/30 bg-setup/40 px-3 py-2" data-testid="hash-file-gaps">
                  <p className="font-semibold">{t("hashFile.gapsTitle")}</p>
                  <ul className="mt-1 grid list-disc gap-1 ps-5">
                    {view.gaps.map((g, i) => (
                      <li key={`${g.code}-${i}`} className="break-words">
                        {t(`hashFile.gap.${g.code}` as MessageKey, g.vars)}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="grid min-w-0 gap-1">
                <p className="font-semibold">{t("hashFile.fieldsTitle")}</p>
                <div className="max-h-80 min-w-0 overflow-auto rounded-lg border border-line">
                  <table className="w-full border-collapse text-xs">
                    <thead className="sticky top-0 bg-paper">
                      <tr>
                        <th className="px-2 py-1 text-right">{t("hashFile.col.row")}</th>
                        <th className="px-2 py-1 text-right">{t("hashFile.col.pos")}</th>
                        <th className="px-2 py-1 text-right">{t("hashFile.col.name")}</th>
                        {(many ? view.fields[0]?.values ?? [] : [""]).map((_, i) => (
                          <th key={i} className="px-2 py-1 text-right">
                            {many ? t("hashFile.col.valueN", { n: i + 1 }) : t("hashFile.col.value")}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {view.fields.map((f) => (
                        <tr key={f.row} className="border-t border-line align-top">
                          <td className="px-2 py-0.5">{f.row}</td>
                          <td className="px-2 py-0.5 whitespace-nowrap">
                            <bdi dir="ltr">
                              {f.from}–{f.to}
                            </bdi>
                          </td>
                          <td className="px-2 py-0.5">{rowName(f.row, f.name)}</td>
                          {f.values.map((v, i) => (
                            <td key={i} className="px-2 py-0.5">
                              <code dir="ltr" className="block whitespace-pre font-mono">
                                {v.trimEnd()}
                              </code>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="grid min-w-0 gap-1">
                <p className="font-semibold">{t("hashFile.rawTitle")}</p>
                <pre dir="ltr" className="max-h-40 min-w-0 overflow-auto rounded-lg border border-line bg-paper p-2 text-left font-mono text-xs whitespace-pre" data-testid="hash-file-raw">
                  {view.doc.replace(/\r\n/g, "\n")}
                </pre>
              </div>
              <p className="text-muted">{t("hashFile.untouched")}</p>
              <p className="text-muted">{t("hashFile.afterImport")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <BarButton disabled={busy} onClick={() => void download()}>
                  {busy ? t("hashFile.downloading") : t("hashFile.download")}
                </BarButton>
              </div>
              <Note text={msg} />
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
