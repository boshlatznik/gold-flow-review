import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Clock, Download, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import {
  createAttendanceDevice,
  attendanceKioskConfig,
  createPhoneLink,
  importAdkanitNumbers,
  revokeWorkerPhone,
  setAttendancePhoneRequired,
  getAttendanceDevices,
  getMemberAttendance,
  regenerateAttendanceDevice,
  revokeAttendanceDevice,
  setAttendanceDeviceWifi,
  setMemberAttendance,
  setWorkerContact,
  getLoginGate,
  setLoginNeedsPunch,
  setWorkerLogin,
  setWorkerClockExempt,
  type DevicesView,
} from "@/modules/attendance/api";
import type { GateRow, GateView } from "@/modules/attendance/server/login-gate.server";
import { useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import type { MemberAttendance } from "@/modules/attendance/server/attendance.server";
import { DRIFT_WARN_S } from "@/modules/attendance/rules/code";
import { israelTime, type PunchSource } from "@/modules/attendance/rules/punch";
import { fillKioskHtml, KIOSK_EXE_PATH, KIOSK_HTML_PATH, kioskHost, kioskLanLinks } from "@/modules/attendance/rules/kiosk";
import { importPayload, isInactive, matchRows, parseEmployeesCsv, parseEmployeesJson, type Match } from "@/modules/attendance/rules/adkanit-import";

import { at2, downloadText, type R } from "./shared";

/**
 * The manager's side of attendance (module "attendance", the owner 8.12.2026) outside /hours: the ניהול → שעון נוכחות card, the fields on the
 * worker card and the Adkanit numbers import. Owner and administration manager (the server checks the same).
 */

// ---------------------------------------------------------------- ניהול → שעון נוכחות

export function AttendanceDevicesPanel() {
  const { t, server } = useT();
  const [view, setView] = useState<DevicesView | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getAttendanceDevices().then((r) => (r.ok ? setView(r.data) : setNote(server(r.error))));
  }, []);
  async function run(fn: () => Promise<R<DevicesView>>) {
    setBusy(true);
    setNote("");
    try {
      const r = await fn();
      if (r.ok) setView(r.data);
      else setNote(server(r.error));
    } finally {
      setBusy(false);
    }
  }
  /** kiosk.txt for the XP corner program, and kiosk.html (public/attendance-kiosk/) with this kiosk's block filled */
  async function download(id: string, what: "txt" | "html") {
    setBusy(true);
    setNote("");
    try {
      const r = await attendanceKioskConfig({ data: { id } });
      if (!r.ok) return setNote(server(r.error));
      if (what === "txt") return downloadText("kiosk.txt", r.data.txt, "text/plain");
      const res = await fetch(KIOSK_HTML_PATH, { cache: "no-store" });
      if (!res.ok) return setNote(t("att.dev.noPage"));
      downloadText("kiosk.html", fillKioskHtml(await res.text(), r.data.config), "text/html");
    } catch {
      setNote(t("att.dev.noPage"));
    } finally {
      setBusy(false);
    }
  }
  const live = view?.devices.filter((d) => !d.revokedAt) ?? [];
  const old = view?.devices.filter((d) => d.revokedAt) ?? [];
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" data-testid="att-devices">
      <h2 className="flex items-center gap-2 text-lg font-bold">
        <Clock className="size-5" aria-hidden />
        {t("att.dev.title")}
      </h2>
      <p className="text-sm text-muted">{t("att.dev.hint")}</p>
      <Note text={note} />
      {view ? (
        <label className="flex w-fit items-center gap-2 text-sm" data-testid="att-require-phone">
          <input type="checkbox" className="size-5" checked={view.requirePasskey} disabled={busy} onChange={(e) => void run(() => setAttendancePhoneRequired({ data: { on: e.target.checked } }))} />
          {t("att.dev.requirePhone")}
        </label>
      ) : null}
      {live.map((d) => {
        const warn = d.lastDriftS !== null && Math.abs(d.lastDriftS) > DRIFT_WARN_S;
        return (
          <div key={d.id} className="grid gap-2 rounded-lg border border-line p-3" data-testid="att-device">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{d.name}</span>
              <span className="font-mono text-xs text-muted" dir="ltr">
                {d.id}
              </span>
              <span className="text-sm text-muted">{t("att.dev.created", { at: at2(d.createdAt) })}</span>
            </div>
            <p className={`text-sm ${warn ? "font-semibold text-hold-ink" : "text-muted"}`} data-testid="att-drift">
              {d.lastScanAt
                ? t(warn ? (d.lastDriftS! > 0 ? "att.dev.driftAhead" : "att.dev.driftBehind") : "att.dev.driftOk", { s: Math.abs(d.lastDriftS ?? 0), at: at2(d.lastScanAt) })
                : t("att.dev.noScan")}
            </p>
            {warn ? (
              <p className="flex items-start gap-2 rounded-lg bg-risk p-2 text-sm text-risk-ink">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {t("att.dev.fixClock")}
              </p>
            ) : null}
            <LanLinks deviceId={d.id} servers={view?.lanServers ?? []} />
            <WifiField
              value={d.wifiIps}
              myIp={view?.myIp ?? ""}
              busy={busy}
              onSave={(v) => void run(() => setAttendanceDeviceWifi({ data: { id: d.id, wifiIps: v } }))}
            />
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy} onClick={() => void download(d.id, "txt")}>
                <Download className="size-4" aria-hidden />
                {t("att.dev.downloadTxt")}
              </BarButton>
              <a className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-line bg-card px-4 text-sm font-semibold" href={KIOSK_EXE_PATH} download>
                <Download className="size-4" aria-hidden />
                {t("att.dev.downloadExe")}
              </a>
              <BarButton tone="ghost" disabled={busy} onClick={() => void download(d.id, "html")}>
                <Download className="size-4" aria-hidden />
                {t("att.dev.downloadHtml")}
              </BarButton>
              <BarButton
                tone="ghost"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("att.dev.regenerateAsk"))) void run(() => regenerateAttendanceDevice({ data: { id: d.id } }));
                }}
              >
                <KeyRound className="size-4" aria-hidden />
                {t("att.dev.regenerate")}
              </BarButton>
              <BarButton
                tone="ghost"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("att.dev.revokeAsk"))) void run(() => revokeAttendanceDevice({ data: { id: d.id } }));
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {t("att.dev.revoke")}
              </BarButton>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-60 gap-1 text-sm">
          {t("att.dev.name")}
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder={t("att.dev.namePlaceholder")} />
        </label>
        <BarButton disabled={busy || !name.trim()} onClick={() => void run(() => createAttendanceDevice({ data: { name, wifiIps: "" } })).then(() => setName(""))}>
          <Plus className="size-4" aria-hidden />
          {t("att.dev.create")}
        </BarButton>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">{t("att.dev.howTitle")}</summary>
        <ol className="mt-2 grid list-decimal gap-1 ps-5">
          <li>{t("att.dev.how1")}</li>
          <li>{t("att.dev.how2")}</li>
          <li>{t("att.dev.how3")}</li>
          <li>{t("att.dev.how4")}</li>
          <li>{t("att.dev.how5")}</li>
          <li>{t("att.dev.how6")}</li>
        </ol>
      </details>
      {old.length ? (
        <p className="text-xs text-muted">
          {t("att.dev.revoked")}: {old.map((d) => `${d.name} (${d.id}, ${at2(d.revokedAt)})`).join(" · ")}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The clock from GOLD FLOW Server (role "שעון כניסה", the owner 13.12.2026): the start link the entrance computer opens (it moves to the standby
 * by itself when GOLD SERVER does not answer) and each server's own page, with its state from the server's last report.
 */
function LanLinks({ deviceId, servers }: { deviceId: string; servers: DevicesView["lanServers"] }) {
  const { t } = useT();
  if (!servers.length)
    return (
      <p className="text-sm text-muted" data-testid="att-lan-none">
        {t("att.dev.lanNone")}{" "}
        <a className="underline" href="/downloads">
          {t("att.dev.lanDownload")}
        </a>
      </p>
    );
  const { start, setup } = kioskLanLinks(kioskHost(servers[0]!), deviceId);
  return (
    <div className="grid gap-1 rounded-lg bg-paper p-2 text-sm" data-testid="att-lan">
      <span className="font-semibold">{t("att.dev.lanTitle")}</span>
      <span>
        {t("att.dev.lanStart")}{" "}
        <a className="font-mono underline" dir="ltr" href={start} target="_blank" rel="noreferrer" data-testid="att-lan-start">
          {start}
        </a>
      </span>
      <span className="text-muted">{t("att.dev.lanHint")}</span>
      <span>
        {t("att.dev.lanSetup")}{" "}
        <a className="font-mono underline" dir="ltr" href={setup} data-testid="att-lan-setup">
          {setup}
        </a>
      </span>
      <span className="text-muted">{t("att.dev.lanSetupHint")}</span>
      <ul className="grid gap-0.5">
        {servers.map((s, i) => {
          const page = kioskLanLinks(kioskHost(s), deviceId).page;
          const on = s.state === "listening";
          return (
            <li key={s.computer} className="flex flex-wrap items-center gap-2" data-testid="att-lan-server">
              <span className="font-semibold" dir="ltr">
                {s.computer}
              </span>
              <span className="text-muted">{t(i === 0 ? "att.dev.lanPrimary" : "att.dev.lanStandby")}</span>
              <span className={on ? "text-ok-ink" : "font-semibold text-hold-ink"}>{on ? t("att.dev.lanOn") : t("att.dev.lanOff", { state: s.state || "—" })}</span>
              <a className="font-mono text-xs underline" dir="ltr" href={page} target="_blank" rel="noreferrer">
                {page}
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function WifiField({ value, myIp, busy, onSave }: { value: string; myIp: string; busy: boolean; onSave: (v: string) => void }) {
  const { t } = useT();
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-60 flex-1 gap-1 text-sm">
        {t("att.dev.wifi")}
        <TextInput value={v} dir="ltr" onChange={(e) => setV(e.target.value)} placeholder="80.0.0.1" />
      </label>
      {myIp ? (
        <BarButton tone="ghost" disabled={busy} onClick={() => setV(v ? `${v},${myIp}` : myIp)}>
          <RefreshCw className="size-4" aria-hidden />
          {t("att.dev.myIp", { ip: myIp })}
        </BarButton>
      ) : null}
      <BarButton tone="ghost" disabled={busy || v === value} onClick={() => onSave(v)}>
        {t("att.save")}
      </BarButton>
    </div>
  );
}

// ---------------------------------------------------------------- site login from the clock (the owner 14.12.2026, rules/login-gate.ts)

/** where a row stands: the gate doesn't apply (owner / exempt / still on Adkanit's clock), or it does and the worker may / may not sign in */
function gateKind(r: GateRow): "owner" | "exempt" | "lumen" | "allowed" | "blocked" {
  if (r.owner) return "owner";
  if (r.exempt) return "exempt";
  if (r.source === "lumen") return "lumen";
  return r.allowed ? "allowed" : "blocked";
}

/**
 * "כניסה לאתר רק עם הרשאה מהשעון": the plant's switch (owner), every person with where they stand before and after it is on, the two
 * commands by hand with a reason (owner / administration), and "פטור מהחתמת שעון" (owner).
 */
export function LoginGatePanel() {
  const { t, server } = useT();
  const me = useProfile();
  const owner = hasRole(me, "owner");
  const [view, setView] = useState<GateView | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getLoginGate().then((r) => (r.ok ? setView(r.data) : setNote(server(r.error))));
  }, []);
  async function run(fn: () => Promise<R<GateView>>) {
    setBusy(true);
    setNote("");
    try {
      const r = await fn();
      if (r.ok) setView(r.data);
      else setNote(server(r.error));
    } finally {
      setBusy(false);
    }
  }
  function permission(r: GateRow, allowed: boolean) {
    const reason = window.prompt(t(allowed ? "gate.mgr.grantWhy" : "gate.mgr.revokeWhy", { name: r.name }))?.trim() ?? "";
    if (!reason) return;
    void run(() => setWorkerLogin({ data: { userId: r.userId, allowed, reason } }));
  }
  if (!view) return <Note text={note} />;
  const lumen = view.rows.filter((r) => gateKind(r) === "lumen");
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" data-testid="login-gate">
      <h2 className="flex items-center gap-2 text-lg font-bold">
        <KeyRound className="size-5" aria-hidden />
        {t("gate.mgr.title")}
      </h2>
      <p className="text-sm text-muted">{t("gate.mgr.hint")}</p>
      <label className="flex w-fit items-center gap-2 text-sm font-semibold" data-testid="login-gate-switch">
        <input type="checkbox" className="size-5" checked={view.on} disabled={busy || !owner} onChange={(e) => void run(() => setLoginNeedsPunch({ data: { on: e.target.checked } }))} />
        {t("gate.mgr.switch")}
      </label>
      {!owner ? <p className="text-xs text-muted">{t("gate.mgr.ownerOnly")}</p> : null}
      {lumen.length ? (
        <p className="flex items-start gap-2 rounded-lg bg-hold p-2 text-sm text-hold-ink" data-testid="login-gate-lumen">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t("gate.mgr.lumen", { names: lumen.map((r) => r.name).join(", ") })}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-start text-muted">
              <th className="p-2 text-start font-semibold">{t("gate.mgr.colName")}</th>
              <th className="p-2 text-start font-semibold">{t("gate.mgr.colState")}</th>
              <th className="p-2 text-start font-semibold">{t("gate.mgr.colExempt")}</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => {
              const kind = gateKind(r);
              return (
                <tr key={r.userId} className="border-t border-line" data-testid="login-gate-row" data-user={r.userId} data-kind={kind}>
                  <td className="p-2 font-semibold">{r.name}</td>
                  <td className={`p-2 ${kind === "blocked" ? "text-late-ink" : kind === "allowed" ? "text-ok-ink" : "text-muted"}`}>
                    {t(`gate.kind.${kind}`)}
                    {r.changedAt && (kind === "allowed" || kind === "blocked") ? <span className="ms-1 text-xs text-muted">· {at2(r.changedAt)}</span> : null}
                  </td>
                  <td className="p-2">
                    {r.owner ? null : (
                      <input
                        type="checkbox"
                        className="size-5"
                        aria-label={t("gate.mgr.colExempt")}
                        checked={r.exempt}
                        disabled={busy || !owner}
                        onChange={(e) => void run(() => setWorkerClockExempt({ data: { userId: r.userId, exempt: e.target.checked } }))}
                      />
                    )}
                  </td>
                  <td className="p-2">
                    {kind === "allowed" ? (
                      <button type="button" className="text-action-ink underline" disabled={busy} onClick={() => permission(r, false)}>
                        {t("gate.mgr.revoke")}
                      </button>
                    ) : kind === "blocked" ? (
                      <button type="button" className="text-action-ink underline" disabled={busy} onClick={() => permission(r, true)}>
                        {t("gate.mgr.grant")}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Note text={note} />
    </section>
  );
}

// ---------------------------------------------------------------- the worker card (components/manage-people.tsx)

let cache: Promise<R<MemberAttendance[]>> | null = null;

/** The Adkanit employee and card numbers, where the worker punches, and their phones. Loaded once for the whole list */
export function MemberAttendanceFields({ userId }: { userId: string }) {
  const { t, server } = useT();
  const [rows, setRows] = useState<MemberAttendance[] | null>(null);
  const [emp, setEmp] = useState("");
  const [card, setCard] = useState("");
  const [source, setSource] = useState<PunchSource>("lumen");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ url: string; qr: string; expiresAt: string } | null>(null);
  useEffect(() => {
    cache ??= getMemberAttendance();
    void cache.then((r) => (r.ok ? setRows(r.data) : setNote(server(r.error))));
  }, []);
  const mine = rows?.find((r) => r.userId === userId);
  const str = (v: number | null | undefined) => (v ? String(v) : "");
  useEffect(() => {
    setEmp(str(mine?.empNo));
    setCard(str(mine?.cardNo));
    setSource(mine?.source ?? "lumen");
    setMobile(mine?.mobile ?? "");
    setEmail(mine?.email ?? "");
  }, [mine?.empNo, mine?.cardNo, mine?.source, mine?.mobile, mine?.email]);
  if (!rows) return null;
  const changed = emp !== str(mine?.empNo) || card !== str(mine?.cardNo) || source !== (mine?.source ?? "lumen");
  async function run(fn: () => Promise<R<MemberAttendance[]>>, ok: string) {
    setBusy(true);
    setNote("");
    try {
      const r = await fn();
      if (!r.ok) return setNote(server(r.error));
      cache = Promise.resolve(r);
      setRows(r.data);
      setNote(ok);
    } finally {
      setBusy(false);
    }
  }
  async function phoneLink() {
    setBusy(true);
    setNote("");
    try {
      const r = await createPhoneLink({ data: { userId } });
      if (!r.ok) return setNote(server(r.error));
      const QR = await import("qrcode");
      setLink({ ...r.data, qr: await QR.toDataURL(r.data.url, { errorCorrectionLevel: "M", margin: 2, width: 220 }) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-2 grid gap-2 rounded-lg border border-line p-2" data-testid="att-member" data-user={userId}>
      <p className="text-sm font-semibold">{t("att.member.title")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          {t("att.empNo")}
          <TextInput inputMode="numeric" maxLength={7} dir="ltr" value={emp} onChange={(e) => setEmp(e.target.value.replace(/\D/g, ""))} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.cardNo")}
          <TextInput inputMode="numeric" maxLength={7} dir="ltr" value={card} onChange={(e) => setCard(e.target.value.replace(/\D/g, ""))} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.member.source")}
          <select className="h-11 rounded-lg border border-line bg-card px-2" value={source} onChange={(e) => setSource(e.target.value === "goldflow" ? "goldflow" : "lumen")}>
            <option value="lumen">{t("att.member.lumen")}</option>
            <option value="goldflow">{t("att.member.goldflow")}</option>
          </select>
        </label>
        <BarButton tone="ghost" disabled={busy || !changed} onClick={() => void run(() => setMemberAttendance({ data: { userId, empNo: emp, cardNo: card, source } }), t("att.member.saved"))}>
          {t("att.save")}
        </BarButton>
      </div>
      {source === "goldflow" && !card ? <p className="text-sm text-hold-ink">{t("att.member.needNo")}</p> : null}
      {mine?.source === "goldflow" ? (
        <div className="flex flex-wrap items-end gap-2" data-testid="att-contact">
          <label className="grid gap-1 text-sm">
            {t("att.contact.mobile")}
            <TextInput inputMode="tel" maxLength={20} dir="ltr" value={mobile} onChange={(e) => setMobile(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            {t("att.contact.email")}
            <TextInput inputMode="email" maxLength={200} dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <BarButton
            tone="ghost"
            disabled={busy || (mobile === (mine.mobile ?? "") && email === (mine.email ?? ""))}
            onClick={() => void run(() => setWorkerContact({ data: { userId, phone: mobile, email } }), t("att.member.saved"))}
          >
            {t("att.save")}
          </BarButton>
          <p className="w-full text-xs text-muted">{t("att.contact.hint")}</p>
        </div>
      ) : null}
      {mine?.source === "goldflow" ? (
        <div className="grid gap-1 text-sm" data-testid="att-phones">
          {mine.phones.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2">
              <span>{t("att.member.phone", { label: p.label || "—", at: at2(p.createdAt) })}</span>
              <button type="button" className="text-action-ink underline" disabled={busy} onClick={() => window.confirm(t("att.member.revokeAsk")) && void run(() => revokeWorkerPhone({ data: { id: p.id } }), t("att.member.saved"))}>
                {t("att.member.revoke")}
              </button>
            </div>
          ))}
          {!mine.phones.length ? <p className="text-risk-ink">{t("att.member.noPhone")}</p> : null}
          {mine.phones.length < 2 ? (
            <div>
              <BarButton tone="ghost" disabled={busy} onClick={() => void phoneLink()}>
                {t("att.member.enroll")}
              </BarButton>
            </div>
          ) : null}
          {link ? (
            <div className="grid justify-items-start gap-1" data-testid="att-enroll-link">
              <img src={link.qr} alt="" width={220} height={220} />
              <p className="break-all font-mono text-xs" dir="ltr">
                {link.url}
              </p>
              <p className="text-muted">{t("att.member.enrollHint", { at: israelTime(new Date(link.expiresAt)) })}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      <Note text={note} />
    </div>
  );
}

// ---------------------------------------------------------------- ייבוא מספרים מעדכנית (the workers screen)

/** Read the file as UTF-8, else as Windows-1255 (Hebrew Windows exports) */
async function readText(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1255").decode(buf);
  }
}

export function AdkanitImport({ members }: { members: { userId: string; name: string }[] }) {
  const { t, server } = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<MemberAttendance[] | null>(null);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || rows) return;
    cache ??= getMemberAttendance();
    void cache.then((r) => (r.ok ? setRows(r.data) : setNote(server(r.error))));
  }, [open]);
  const refs = useMemo(() => members.map((m) => ({ ...m, empNo: rows?.find((r) => r.userId === m.userId)?.empNo ?? null, cardNo: rows?.find((r) => r.userId === m.userId)?.cardNo ?? null })), [members, rows]);
  const nameOf = (id: string) => members.find((m) => m.userId === id)?.name ?? id;
  async function pick(f: File | undefined) {
    if (!f) return;
    setNote("");
    const text = await readText(f);
    const r = /\.json$/i.test(f.name) ? parseEmployeesJson(text) : parseEmployeesCsv(text);
    if (!r.ok) return setNote(t(r.error === "empty" ? "att.imp.empty" : "att.imp.noColumns"));
    const m = matchRows(r.rows, refs);
    setMatches(m);
    // ticked by default: a sure match of an active Adkanit worker
    setPicked(Object.fromEntries(m.flatMap((x, i) => ((x.by === "emp" || x.by === "name") && !isInactive(x.row.status) ? [[i, x.candidates[0]!]] : []))));
  }
  async function save() {
    if (!matches) return;
    setBusy(true);
    setNote("");
    try {
      const picks = Object.entries(picked)
        .filter(([, id]) => id)
        .map(([i, userId]) => ({ userId, ...matches[Number(i)]!.row }));
      const r = await importAdkanitNumbers({ data: { rows: importPayload(picks) } });
      if (!r.ok) return setNote(server(r.error));
      cache = Promise.resolve({ ok: true, data: r.data.members });
      setRows(r.data.members);
      setMatches(null);
      setNote(t("att.imp.saved", { n: r.data.saved }));
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <div>
        <BarButton tone="ghost" onClick={() => setOpen(true)}>
          {t("att.imp.title")}
        </BarButton>
      </div>
    );
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" data-testid="att-import">
      <h3 className="font-bold">{t("att.imp.title")}</h3>
      <p className="text-sm text-muted">{t("att.imp.hint")}</p>
      <input type="file" accept=".csv,.json,text/csv,application/json" onChange={(e) => void pick(e.target.files?.[0])} data-testid="att-import-file" />
      <Note text={note} />
      {matches ? (
        <>
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted">
                  <th className="p-1 text-start">✓</th>
                  <th className="p-1 text-start">{t("att.imp.adkName")}</th>
                  <th className="p-1 text-start">{t("att.empNo")}</th>
                  <th className="p-1 text-start">{t("att.cardNo")}</th>
                  <th className="p-1 text-start">{t("att.imp.dept")}</th>
                  <th className="p-1 text-start">{t("att.imp.member")}</th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m, i) => (
                  <tr key={i} className={`border-t border-line ${isInactive(m.row.status) ? "text-muted opacity-60" : ""}`} data-testid="att-import-row">
                    <td className="p-1">
                      <input type="checkbox" className="size-5" checked={Boolean(picked[i])} disabled={!picked[i] && m.by === "none"} onChange={(e) => setPicked({ ...picked, [i]: e.target.checked ? picked[i] || m.candidates[0] || "" : "" })} />
                    </td>
                    <td className="p-1">
                      {m.row.name}
                      {isInactive(m.row.status) ? ` · ${t("att.imp.inactive")}` : ""}
                    </td>
                    <td className="p-1">{m.row.empNo}</td>
                    <td className="p-1">{m.row.cardNo ?? ""}</td>
                    <td className="p-1">{m.row.department}</td>
                    <td className="p-1">
                      {m.by === "none" ? (
                        <select className="h-9 rounded-md border border-line bg-card px-1" value={picked[i] ?? ""} onChange={(e) => setPicked({ ...picked, [i]: e.target.value })}>
                          <option value="">{t("att.imp.noMatch")}</option>
                          {members.map((x) => (
                            <option key={x.userId} value={x.userId}>
                              {x.name}
                            </option>
                          ))}
                        </select>
                      ) : m.by === "ambiguous" ? (
                        <select className="h-9 rounded-md border border-line bg-card px-1" value={picked[i] ?? ""} onChange={(e) => setPicked({ ...picked, [i]: e.target.value })}>
                          <option value="">{t("att.imp.choose")}</option>
                          {m.candidates.map((id) => (
                            <option key={id} value={id}>
                              {nameOf(id)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span>
                          {nameOf(m.candidates[0]!)} <span className="text-muted">· {t(m.by === "emp" ? "att.imp.byEmp" : "att.imp.byName")}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <BarButton disabled={busy || !Object.values(picked).some(Boolean)} onClick={() => void save()}>
              {t("att.imp.save", { n: Object.values(picked).filter(Boolean).length })}
            </BarButton>
          </div>
        </>
      ) : null}
    </section>
  );
}
