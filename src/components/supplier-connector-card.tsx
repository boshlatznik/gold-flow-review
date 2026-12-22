/**
 * מדפסת במשרד הספק, מהכניסה של הספק עצמו (CTO 25.11).
 * אותה תוכנית (GoldFlowConnector.exe) ואותו קוד: התוכנית מציגה קוד, הספק מדביק אותו כאן,
 * והשרת מחבר אותו לספק של המשתמש המחובר. אין בחירת ספק, ואין מיגרציה או גרסה חדשה לתוכנית.
 */
import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import { claimMyConnector, myConnectors, type PartnerConnector } from "@/lib/mes/api";
import { normalizePairingCode } from "@/lib/mes/rules/remote-printer";
import { useT } from "@/lib/i18n";

export const CONNECTOR_DOWNLOAD = "/supplier-connector/GoldFlowConnector.exe";

export function SupplierConnectorCard() {
  const { t, server } = useT();
  const [links, setLinks] = useState<PartnerConnector[] | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    void myConnectors().then((res) => {
      if (!live) return;
      if (res.ok) setLinks(res.data.connectors);
      else setLinks([]);
    });
    return () => {
      live = false;
    };
  }, []);

  async function connect() {
    if (!normalizePairingCode(code)) {
      setNote({ ok: false, text: t("conn.codeShape") });
      return;
    }
    setBusy(true);
    setNote(null);
    const res = await claimMyConnector({ data: { code } });
    setBusy(false);
    if (!res.ok) {
      setNote({ ok: false, text: res.error.startsWith("הקוד") ? t("conn.badCode") : server(res.error) });
      return;
    }
    setLinks(res.data.connectors);
    setCode("");
    setNote({ ok: true, text: t("conn.done") });
  }

  return (
    <section className="grid gap-3 rounded-lg border border-line bg-card p-3 sm:col-span-2 lg:col-span-3" aria-label={t("conn.title")} data-testid="supplier-connector">
      <div className="flex items-center gap-2">
        <Printer className="size-6 shrink-0 text-action-ink" aria-hidden />
        <h2 className="text-lg font-bold">{t("conn.title")}</h2>
      </div>
      <ol className="grid list-decimal gap-1 ps-5 text-sm">
        <li>{t("conn.step1")}</li>
        <li>{t("conn.step2")}</li>
        <li>{t("conn.step3")}</li>
        <li>{t("conn.step4")}</li>
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <a
          className="inline-flex h-11 items-center rounded-lg border border-line bg-card px-4 font-semibold text-action-ink active:border-action"
          href={CONNECTOR_DOWNLOAD}
          download
        >
          {t("conn.download")}
        </a>
        <label className="grid gap-1 text-sm font-semibold">
          {t("conn.code")}
          <input
            className="h-11 w-40 rounded-lg border border-line bg-card px-2 text-center text-lg tracking-widest"
            dir="ltr"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="ABCD-EFGH"
            autoComplete="off"
          />
        </label>
        <button
          type="button"
          className="h-11 rounded-lg bg-action px-4 font-semibold text-action-on disabled:opacity-50"
          disabled={busy || !code.trim()}
          onClick={() => void connect()}
        >
          {t("conn.connect")}
        </button>
      </div>
      {note ? (
        <p className={`text-sm ${note.ok ? "text-run-ink" : "text-late-ink"}`} role="status">
          {note.text}
        </p>
      ) : null}
      {links && links.length ? (
        <ul className="grid gap-1 text-sm">
          {links.map((link) => (
            <li key={link.agentId} className="min-w-0">
              <span className="font-semibold">{link.computer || link.partnerName}</span>
              {" · "}
              {link.online ? t("conn.online") : t("conn.offline")}
              {link.printers.length ? ` · ${link.printers.map((p) => p.name).join(", ")}` : ""}
            </li>
          ))}
        </ul>
      ) : links ? (
        <p className="text-sm text-muted">{t("conn.none")}</p>
      ) : null}
    </section>
  );
}
