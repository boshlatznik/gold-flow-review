import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { createServerCode, disconnectServer, getServersScreen, sendServerCommand, type ServersScreen, type ServerView } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { CI_TOKEN_RE, SERVER_PROFILES, hostBehind, serverState, shownServers, switchableRoles, type PrinterFinding, type ServerProfile, type ServerRole, type StorageFacts } from "@/lib/mes/rules/gold-server";
import type { HashParitySummary } from "@/lib/mes/rules/hash-parity";
import { useT, type MessageKey } from "@/lib/i18n";
import { ErpImportSource } from "@/components/erp-import-source";
import { ServerDutyPanel } from "@/components/server-duty-panel";
import { WHATS_NEW } from "@/lib/mes/rules/downloads";

const gb = (bytes: number) => (Math.round((bytes / 1024 ** 3) * 10) / 10).toString();

/** מראה הקבצים והמטמון של שרת ראשי (שלב 10): כמה, כמה מקום, סנכרון אחרון, ייצוא אחרון ושגיאה */
function StorageLines({ files, cache }: { files: StorageFacts | null; cache: StorageFacts | null }) {
  const { t } = useT();
  return (
    <div className="text-xs text-muted" dir="auto">
      {files ? (
        <div>
          {files.mode === "live"
            ? t("srv.files", { files: files.files, gb: gb(files.bytes), when: files.lastSyncAt ? fmtDateTime(files.lastSyncAt) : t("srv.never") })
            : t("srv.mirrorWatch", { files: files.remoteFiles, gb: gb(files.remoteBytes) })}
          {files.exportDay ? ` · ${t("srv.export", { day: files.exportDay })}` : ""}
        </div>
      ) : null}
      {cache ? <div>{t("srv.cache", { gb: gb(cache.bytes), cap: gb(cache.capBytes) })}</div> : null}
      {[files, cache].map((f, i) => (f?.error ? <div key={i} className="text-risk-ink">{t("srv.modError", { what: f.error })}</div> : null))}
    </div>
  );
}

/** ההשוואה של שאילתות חשבשבת (שלב 14): כמה זהות וכמה שונות, ההבדל האחרון ואיפה, והאם הרף עבר. בלי שורה אחת מחשבשבת */
function HashParityLines({ p }: { p: HashParitySummary }) {
  const { t } = useT();
  const all = Object.values(p.kinds).reduce((a, k) => ({ match: a.match + k.match, diff: a.diff + k.diff }), { match: 0, diff: 0 });
  return (
    <div className="text-xs text-muted" dir="auto" data-testid="hash-parity">
      <div>{t("srv.parity.title")}</div>
      {all.match + all.diff === 0 ? (
        <div>{t("srv.parity.none")}</div>
      ) : (
        <>
          <div>
            {t("srv.parity.counts", all)}
            {" · "}
            {p.lastDiffAt ? t("srv.parity.lastDiff", { when: fmtDateTime(p.lastDiffAt) }) : p.since ? t("srv.parity.noDiff", { when: fmtDateTime(p.since) }) : ""}
          </div>
          {p.unseen.length ? <div>{t("srv.parity.unseen", { kinds: p.unseen.join(", ") })}</div> : null}
          {p.barMet ? <div className="text-ok-ink">{t("srv.parity.barMet")}</div> : null}
          {p.diffs.map((d, i) => (
            <div key={`${d.at}|${i}`} className="text-risk-ink">
              {t("srv.parity.diff", {
                when: fmtDateTime(d.at),
                kind: d.kind,
                old: d.old.rows,
                new: d.new.rows,
                oldFail: d.old.ok ? "" : t("srv.parity.failed"),
                newFail: d.new.ok ? "" : t("srv.parity.failed"),
                parts: d.parts.length ? ` · ${d.parts.map((x) => `${x.part} ${x.old}/${x.new}`).join(", ")}` : "",
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * ניהול ← שרתים (docs/specs/gold-flow-server.md §3): כל מחשב שמריץ את GOLD FLOW Server, של המפעל ושל ספקים.
 * "הוספת שרת" יוצר קוד חד-פעמי (8 תווים, רבע שעה) שמוצג פעם אחת בלבד. "נתק שרת" סוגר את הטוקן שלו מיד.
 * בלי GOLD_SERVER_TOKEN_SECRET באתר — המסך אומר את זה, ויצירת קוד נדחית גם בשרת.
 */
/** a read check from Hashavshevet (customers, page after page): counts only, nothing imported here. The setup's import step uses the same */
function ErpReadCheck() {
  const { t } = useT();
  const [rows, setRows] = useState<number | null>(null);
  return (
    <div className="rounded-xl border border-line bg-card p-3" data-testid="erp-read-check">
      <ErpImportSource kind="customers" onBatch={async (b) => setRows((n) => (n ?? 0) + b.rows.length)} />
      {rows !== null ? <div className="mt-2 text-sm">{t("erpimp.readCount", { n: rows })}</div> : null}
    </div>
  );
}

export function ServersPanel() {
  const { t } = useT();
  const [data, setData] = useState<ServersScreen | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<ServerProfile>("print-only");
  const [name, setName] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editRoles, setEditRoles] = useState("");

  const load = async () => {
    const res = await getServersScreen();
    if (res.ok) {
      setData(res.data);
      setError("");
    } else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function makeCode() {
    setBusy(true);
    setCode(null);
    const res = await createServerCode({ data: { profile, name, partnerId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setCode({ code: res.data.code, expiresAt: res.data.expiresAt });
    setCopied(false);
  }

  async function disconnect(s: ServerView) {
    if (!window.confirm(t("srv.disconnectConfirm", { name: s.name || s.computer }))) return;
    setBusy(true);
    const res = await disconnectServer({ data: { serverId: s.id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    void load();
  }

  async function searchNow(s: ServerView) {
    setBusy(true);
    const res = await sendServerCommand({ data: { serverId: s.id, verb: "rediscover", args: {} } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("srv.sent"));
    void load();
  }

  /** the owner moves one computer to the newest version now (or back to its ring with ""); the site offers it at the next hello */
  async function pin(s: ServerView, version: string) {
    if (!window.confirm(version ? t("srv.pin.confirm", { name: s.name || s.computer, v: version }) : t("srv.unpin.confirm", { name: s.name || s.computer }))) return;
    setBusy(true);
    const res = await sendServerCommand({ data: { serverId: s.id, verb: "pin", args: { version } } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("srv.sent"));
    void load();
  }

  async function selftest(s: ServerView) {
    setBusy(true);
    const res = await sendServerCommand({ data: { serverId: s.id, verb: "selftest", args: {} } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("srv.sent"));
    void load();
  }

  const now = data ? new Date(data.now) : new Date();
  const supplier = profile === "external-supplier";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-title">{t("srv.title")}</h2>
        <BarButton tone="ghost" disabled={busy} onClick={() => void load()}>
          {t("srv.refresh")}
        </BarButton>
      </div>
      <p className="text-sm text-muted">{t("srv.hint")}</p>
      <ErpReadCheck />
      {data?.configured ? <ServerDutyPanel owner={data.owner} /> : null}
      {data && !data.configured ? (
        <p role="alert" data-testid="servers-not-configured" className="rounded-xl border border-late-ink bg-late px-4 py-3 text-sm font-semibold text-late-ink">
          {t("srv.notConfigured")}
        </p>
      ) : null}
      <Note text={error} />
      {info ? <p className="text-sm text-run-ink">{info}</p> : null}

      <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-4 py-3">
        <h3 className="font-bold text-title">{t("srv.add")}</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm">
            {t("srv.profile")}
            <select className="min-h-11 rounded-lg border border-line bg-card px-2" value={profile} onChange={(e) => setProfile(e.target.value as ServerProfile)}>
              {SERVER_PROFILES.map((p) => (
                <option key={p} value={p}>
                  {t(`srv.profile.${p}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("srv.name")}
            <input className="min-h-11 rounded-lg border border-line bg-card px-2" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          {supplier ? (
            <label className="flex flex-col gap-1 text-sm">
              {t("srv.supplier")}
              <select className="min-h-11 rounded-lg border border-line bg-card px-2" value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                <option value="">{t("srv.pickSupplier")}</option>
                {data?.suppliers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <BarButton tone="action" disabled={busy || !data?.configured || (supplier && !partnerId)} onClick={() => void makeCode()}>
            {t("srv.makeCode")}
          </BarButton>
        </div>
        {code ? (
          <div className="flex flex-col gap-1">
            {/* הבעלים 14.12.2026 ("הקוד מוצג מבולגן"): כל השורה הייתה dir="ltr" — המשפט בעברית והקוד התערבבו ("TBP-67BMהקוד לאשף: 3").
                התווית בכיוון של המסך, הקוד לבד ב־<bdi dir="ltr"> במונו, וכפתור העתקה */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-muted">{t("srv.codeLabel")}</span>
              <bdi dir="ltr" className="select-all rounded-lg border-2 border-dashed border-action px-3 py-1 font-mono text-2xl font-bold tracking-widest text-title" data-testid="server-code">
                {code.code}
              </bdi>
              <button
                type="button"
                className="h-11 rounded-lg border border-line bg-card px-3 text-sm font-semibold"
                onClick={() => void navigator.clipboard?.writeText(code.code).then(() => setCopied(true))}
              >
                {copied ? t("srv.codeCopied") : t("srv.codeCopy")}
              </button>
            </div>
            <span className="text-xs text-muted">{t("srv.codeHint", { time: fmtDateTime(code.expiresAt) })}</span>
          </div>
        ) : null}
      </section>

      {data === null && !error ? <p className="text-sm text-muted">{t("srv.loading")}</p> : null}
      {data && !data.servers.length ? <p className="text-sm text-muted">{t("srv.none")}</p> : null}
      {data?.servers.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-start text-sm">
            <thead>
              <tr className="text-muted">
                <th className="p-2 text-start">{t("srv.col.name")}</th>
                <th className="p-2 text-start">{t("srv.col.kind")}</th>
                <th className="p-2 text-start">{t("srv.col.roles")}</th>
                <th className="p-2 text-start">{t("srv.col.modules")}</th>
                <th className="p-2 text-start">{t("srv.col.version")}</th>
                <th className="p-2 text-start">{t("srv.col.lastSeen")}</th>
                <th className="p-2 text-start">{t("srv.col.state")}</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {shownServers(data.servers).map((s) => {
                const state = serverState(s, now);
                return (
                  <tr key={s.id} className="border-t border-line align-top" data-testid="server-row">
                    <td className="p-2">
                      <b className="text-title">{s.name || s.computer}</b>
                      {s.name && s.computer && s.name !== s.computer ? <div className="text-xs text-muted">{s.computer}</div> : null}
                      {s.diskFreeGb != null ? <div className="text-xs text-muted">{t("srv.disk", { n: s.diskFreeGb })}</div> : null}
                      {s.modules.includes("printers") ? <PrinterList s={s} /> : null}
                    </td>
                    <td className="p-2">{s.kind === "supplier" ? t("srv.kind.supplier", { name: s.supplierName }) : t("srv.kind.plant")}</td>
                    <td className="p-2">{s.roles.map((r) => t(`srv.role.${r as ServerRole}` as MessageKey)).join(", ")}</td>
                    <td className="p-2" dir="ltr">
                      {s.modules.map((m) => (s.moduleStates[m] ? `${m}: ${s.moduleStates[m]}` : m)).join(", ")}
                      <StorageLines files={s.files} cache={s.cache} />
                      {s.ciSetup.length ? (
                        <details className="text-xs text-muted" dir="ltr" data-testid="server-ci-setup">
                          <summary className="cursor-pointer" dir="auto">
                            {t("srv.ciSetup")}
                          </summary>
                          {s.ciSetup.map((l, i) => (
                            <div key={i}>{l}</div>
                          ))}
                        </details>
                      ) : null}
                      {s.hashParity ? <HashParityLines p={s.hashParity} /> : null}
                    </td>
                    <td className="p-2" dir="ltr">
                      {s.version || "—"}
                      {s.hostVersion ? (
                        <div className="text-xs text-muted" dir="auto" data-testid="server-host-version">
                          {t("srv.host", { v: s.hostVersion })}
                        </div>
                      ) : null}
                      {s.hostUpdate ? (
                        <div className={`text-xs ${s.hostUpdate.state === "failed" || s.hostUpdate.state === "rolled-back" ? "text-risk-ink" : "text-muted"}`} dir="auto" data-testid="server-host-update">
                          {t(`srv.hostUpdate.${s.hostUpdate.state}` as MessageKey, { v: s.hostUpdate.target })}
                        </div>
                      ) : null}
                      {hostBehind(s.hostVersion, WHATS_NEW.server.version) && !(s.hostUpdate?.state === "installing" && s.hostUpdate.target === WHATS_NEW.server.version) ? (
                        <div className="text-xs text-risk-ink" dir="auto" data-testid="server-host-old">
                          {t("srv.hostOld", { latest: WHATS_NEW.server.version })}{" "}
                          <a className="underline" href="/downloads">
                            {t("srv.hostOld.link")}
                          </a>
                        </div>
                      ) : null}
                      {s.pinnedVersion ? <div className="text-xs text-muted">{t("srv.pinned", { v: s.pinnedVersion })}</div> : null}
                    </td>
                    <td className="p-2">{s.lastHelloAt ? fmtDateTime(s.lastHelloAt) : t("srv.never")}</td>
                    <td className="p-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${state === "online" ? "bg-run text-run-ink" : state === "late" ? "bg-risk text-risk-ink" : state === "revoked" ? "bg-paper text-muted" : "bg-late text-late-ink"}`}>
                        {t(`srv.state.${state}` as MessageKey)}
                      </span>
                      {s.pendingCommands ? <div className="text-xs text-muted">{t("srv.pending", { n: s.pendingCommands })}</div> : null}
                      {s.rolesPending ? (
                        <div className="text-xs text-muted" data-testid="server-roles-pending">
                          {t("srv.roles.pending")}
                        </div>
                      ) : null}
                    </td>
                    <td className="p-2">
                      {state !== "revoked" ? (
                        <div className="flex flex-wrap gap-1">
                          {s.modules.includes("printers") ? (
                            <BarButton tone="ghost" disabled={busy} onClick={() => void searchNow(s)}>
                              {t("srv.printers.search")}
                            </BarButton>
                          ) : null}
                          {data.owner && s.kind === "plant" && !s.rolesPending ? (
                            <BarButton tone="ghost" disabled={busy} onClick={() => setEditRoles(editRoles === s.id ? "" : s.id)}>
                              {t("srv.roles.edit")}
                            </BarButton>
                          ) : null}
                          {data.owner && s.pinnedVersion ? (
                            <BarButton tone="ghost" disabled={busy} onClick={() => void pin(s, "")} data-testid="server-unpin">
                              {t("srv.unpin")}
                            </BarButton>
                          ) : data.owner && s.version !== WHATS_NEW.server.version ? (
                            <BarButton tone="ghost" disabled={busy} onClick={() => void pin(s, WHATS_NEW.server.version)} data-testid="server-pin">
                              {t("srv.pin", { v: WHATS_NEW.server.version })}
                            </BarButton>
                          ) : null}
                          <BarButton tone="ghost" disabled={busy} onClick={() => void selftest(s)}>
                            {t("srv.selftest")}
                          </BarButton>
                          <BarButton tone="ghost" disabled={busy} onClick={() => void disconnect(s)}>
                            {t("srv.disconnect")}
                          </BarButton>
                        </div>
                      ) : null}
                      {editRoles === s.id && state !== "revoked" ? (
                        <RolesEditor
                          s={s}
                          onDone={(msg) => {
                            setEditRoles("");
                            setInfo(msg);
                            void load();
                          }}
                        />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/** GitHub's page that shows a new runner's registration token (CI role, gold-ci) */
const CI_TOKEN_PAGE = "https://github.com/boshlatznik/GOLD_MES/settings/actions/runners/new?arch=x64&os=linux";

/**
 * The owner turns a plant server's roles on / off (the owner 15.12, "כן, לבנות מהאתר"). The server applies it by itself with its SYSTEM updater
 * within 30 minutes and reports back; Hashavshevet (erp) stays in the computer's own setup window (its Windows password is typed there).
 */
function RolesEditor({ s, onDone }: { s: ServerView; onDone: (msg: string) => void }) {
  const { t } = useT();
  const allowed = switchableRoles(s.profile);
  const [picked, setPicked] = useState<ServerRole[]>(() => allowed.filter((r) => s.roles.includes(r)));
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // the CI role is on but its runner is not running (16.12: WSL waited for a restart): set it up again with a new token
  const ciStuck = s.roles.includes("ci") && allowed.includes("ci") && s.moduleStates["ci-runner"] !== "running";
  const [reinstall, setReinstall] = useState(false);
  const on = [...picked.filter((r) => !s.roles.includes(r)), ...(reinstall && ciStuck && picked.includes("ci") ? (["ci"] as ServerRole[]) : [])];
  const off = allowed.filter((r) => s.roles.includes(r) && !picked.includes(r));
  const needToken = on.includes("ci");
  const ready = (on.length > 0 || off.length > 0) && (!needToken || CI_TOKEN_RE.test(token.trim()));

  async function send() {
    setBusy(true);
    const res = await sendServerCommand({ data: { serverId: s.id, verb: "set-roles", args: { on: on.join(","), off: off.join(","), ...(needToken ? { ciToken: token.trim() } : {}) } } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onDone(t("srv.roles.sent"));
  }

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-lg border border-line p-2 text-sm" data-testid="server-roles-editor">
      <div className="font-semibold text-title">{t("srv.roles.title")}</div>
      {allowed.map((r) => (
        <label key={r} className="flex items-center gap-2">
          <input type="checkbox" checked={picked.includes(r)} onChange={(e) => setPicked(e.target.checked ? [...picked, r] : picked.filter((x) => x !== r))} />
          {t(`srv.role.${r}` as MessageKey)}
        </label>
      ))}
      {ciStuck && picked.includes("ci") ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={reinstall} onChange={(e) => setReinstall(e.target.checked)} />
          {t("srv.roles.ciReinstall")}
        </label>
      ) : null}
      {needToken ? (
        <label className="flex flex-col gap-1">
          <span>
            {t("srv.roles.ciToken")}{" "}
            <a className="underline" href={CI_TOKEN_PAGE} target="_blank" rel="noreferrer">
              {t("srv.roles.ciTokenLink")}
            </a>
          </span>
          <input className="rounded border border-line px-2 py-1" dir="ltr" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
      ) : null}
      <div className="text-xs text-muted">{t("srv.roles.hint")}</div>
      {error ? <div className="text-xs text-risk-ink">{error}</div> : null}
      <div>
        <BarButton disabled={busy || !ready} onClick={() => void send()}>
          {t("srv.roles.send")}
        </BarButton>
      </div>
    </div>
  );
}

/** המדפסות שהשרת מצא (§4): במחשב, ברשת, ומי רואה כל אחת. רק קריאה — לא מדפיס ולא משנה כלום */
function PrinterList({ s }: { s: ServerView }) {
  const { t } = useT();
  const p = s.printers;
  const count = p.local.length + p.network.length;
  const row = (f: PrinterFinding, i: number) => (
    <li key={`${f.name}|${f.ip}|${f.seenOnlyBy}|${i}`} data-testid="printer-row">
      <span dir="auto">{f.name || f.ip}</span>
      {f.ip && f.ip !== f.name ? <span dir="ltr"> {f.ip}</span> : null}
      {f.model && f.model !== f.name ? <span dir="auto"> · {f.model}</span> : null}
      {f.shared ? <span> · {t("srv.printers.shared")}</span> : null}
      {f.openPorts.length ? <span dir="ltr"> · {t("srv.printers.ports", { ports: f.openPorts.join(", ") })}</span> : null}
      {f.seenOnlyBy ? <span className="text-risk-ink"> · {t("srv.printers.seenOnlyBy", { user: f.seenOnlyBy })}</span> : null}
      {f.known ? <span className="text-run-ink"> · {t("srv.printers.known")}</span> : null}
    </li>
  );
  return (
    <details className="mt-1 text-xs text-muted" data-testid="printer-list">
      <summary className="cursor-pointer">{t("srv.printers.title", { n: count })}</summary>
      {count === 0 ? <div>{t("srv.printers.none")}</div> : null}
      {p.local.length ? (
        <>
          <div className="mt-1 font-bold">
            {t("srv.printers.local")}
            {p.localAt ? <span className="font-normal"> · {t("srv.printers.at", { time: fmtDateTime(p.localAt) })}</span> : null}
          </div>
          <ul className="list-disc ps-4">{p.local.map(row)}</ul>
        </>
      ) : null}
      {p.network.length ? (
        <>
          <div className="mt-1 font-bold">
            {t("srv.printers.network")}
            {p.networkAt ? <span className="font-normal"> · {t("srv.printers.at", { time: fmtDateTime(p.networkAt) })}</span> : null}
          </div>
          <ul className="list-disc ps-4">{p.network.map(row)}</ul>
        </>
      ) : null}
      {!p.networkOn ? <div className="mt-1">{t("srv.printers.networkOff")}</div> : null}
    </details>
  );
}
