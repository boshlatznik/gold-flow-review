// The import step's source (the owner 9.12: "ייבוא לקוחות ופריטים ... מחשבשבת או מקובץ"): "מקובץ" always, "מחשבשבת" only when the plant has
// a GOLD FLOW Server with the Hashavshevet role online now (erpImportAvailable). Choosing Hashavshevet reads page after page through
// that server (erpReadStart / erpReadPoll) and hands each page to `onBatch`: builder C's importRows({ kind, source, rows, mapping }).
// The wizard's import step (C's component) renders this and keeps its own file path for "מקובץ".
import { useEffect, useRef, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { erpImportAvailable, erpReadPoll, erpReadStart, type ErpAvailability, type ErpReadPoll } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { erpSourceOptions } from "@/lib/mes/rules/gold-server";

type Batch = Extract<ErpReadPoll, { state: "done" }>["batch"];

const POLL_MS = 3000;
/** a page that has not come back in this long is reported as failed (the server answers within a minute) */
const PAGE_WAIT_MS = 5 * 60_000;

export function ErpImportSource({ kind, onFile, onBatch }: { kind: "customers" | "items"; onFile?: () => void; onBatch: (batch: Batch) => Promise<void> }) {
  const { t, server } = useT();
  const [avail, setAvail] = useState<ErpAvailability | null>(null);
  const [page, setPage] = useState<number | null>(null);
  const [companies, setCompanies] = useState<string[]>([]);
  const [error, setError] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void erpImportAvailable().then((r) => alive.current && setAvail(r.ok ? r.data : { available: false }));
    return () => {
      alive.current = false;
    };
  }, []);

  async function readAll(company = "") {
    setError("");
    setCompanies([]);
    for (let n = 0; n !== null && alive.current; ) {
      setPage(n);
      const start = await erpReadStart({ data: { kind, page: n, company } });
      if (!start.ok) return (setError(server(start.error)), setPage(null));
      const until = Date.now() + PAGE_WAIT_MS;
      let res: ErpReadPoll = { state: "waiting" };
      while (res.state === "waiting" && Date.now() < until && alive.current) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const p = await erpReadPoll({ data: { id: start.data.id } });
        if (!p.ok) return (setError(server(p.error)), setPage(null));
        res = p.data;
      }
      if (res.state === "failed") {
        setPage(null);
        if (res.companies.length) setCompanies(res.companies);
        return setError(t("erpimp.failed", { why: res.error }));
      }
      if (res.state !== "done") return (setError(t("erpimp.failed", { why: "timeout" })), setPage(null));
      await onBatch(res.batch);
      if (res.nextPage === null) break;
      n = res.nextPage;
    }
    setPage(null);
  }

  return (
    <div className="grid gap-3" dir="auto">
      <div className="text-sm font-semibold">{t("erpimp.source")}</div>
      <div className="flex flex-wrap gap-2">
        {onFile ? (
          <BarButton onClick={onFile} disabled={page !== null}>
            {t("erpimp.file")}
          </BarButton>
        ) : null}
        {erpSourceOptions(avail).includes("hashavshevet") ? (
          <BarButton onClick={() => void readAll()} disabled={page !== null}>
            {t("erpimp.hash")}
          </BarButton>
        ) : null}
      </div>
      {avail?.available && avail.serverName ? <div className="text-xs text-muted">{t("erpimp.hashVia", { name: avail.serverName })}</div> : null}
      {page !== null ? <div className="text-sm">{t("erpimp.reading", { n: page + 1 })}</div> : null}
      {companies.length ? (
        <div className="grid gap-2">
          <div className="text-sm">{t("erpimp.company")}</div>
          <div className="flex flex-wrap gap-2">
            {companies.map((c) => (
              <BarButton key={c} tone="ghost" onClick={() => void readAll(c)}>
                {c}
              </BarButton>
            ))}
          </div>
        </div>
      ) : null}
      <Note text={error} />
    </div>
  );
}
