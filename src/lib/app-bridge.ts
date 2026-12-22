/**
 * The one app (the owner 2.12): the page's side of the bridge to the Android shell, protocol 1 (docs/specs/one-app-bridge.md).
 * In the app: window.GoldApp.call(id, method, argsJson) → window.__goldApp(id, replyJson); events via window.__goldAppEvent(name, dataJson).
 * In a browser (no window.GoldApp): every screen still works. `inApp()` is false and the callers keep their web path (web camera,
 * web sign pad, geolocation); `enqueue` sends /api/app/action at once (§7).
 * Browser-safe: no server imports. Nothing here decides a business rule.
 */

export const BRIDGE_PROTOCOL = 1;

export type BridgeErrorCode = "not_supported" | "invalid_args" | "cancelled" | "permission_denied" | "busy" | "offline" | "forbidden" | "internal";
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  constructor(code: BridgeErrorCode, message?: string) {
    super(message || code);
    this.code = code;
    this.name = "BridgeError";
  }
}
const CODES: readonly BridgeErrorCode[] = ["not_supported", "invalid_args", "cancelled", "permission_denied", "busy", "offline", "forbidden", "internal"];
export const errorCode = (v: unknown): BridgeErrorCode => (CODES.includes(v as BridgeErrorCode) ? (v as BridgeErrorCode) : "internal");

export type ScanKind = "qr" | "code128" | "gs1" | "ean13" | "ean8" | "code39" | "datamatrix";
export type LocalFile = { id: string; width: number; height: number; bytes: number; at: string };
export type QueueAction = "truck.load" | "ship.pallet" | "ship.carton" | "receive.scan" | "notes.sign" | "pod.photo";
export type QueueItem = {
  clientId: string;
  action: QueueAction;
  label: string;
  at: string;
  state: "waiting" | "sending" | "sent" | "refused";
  attempts: number;
  error: { status: number; code: string; message: string } | null;
  result: unknown;
};
export type AppInfo = { protocol: number; version: string; versionCode: number; mode: "user" | "truck"; channel: "stable" | "beta"; android: number; model: string; lang: string; online: boolean };
export type Capabilities = { scan: boolean; photo: boolean; document: boolean; sign: boolean; location: boolean; queue: boolean; push: boolean };

type Methods = {
  "app.info": [Record<string, never>, AppInfo];
  capabilities: [Record<string, never>, Capabilities];
  "scan.start": [{ kinds?: ScanKind[]; continuous?: boolean; title?: string; hint?: string; torch?: boolean }, { session: string }];
  "scan.feedback": [{ session: string; tone: "ok" | "warn" | "bad"; text: string }, Record<string, never>];
  "scan.stop": [{ session: string }, Record<string, never>];
  photo: [{ max: number; document?: boolean; title?: string }, { files: LocalFile[] }];
  sign: [{ title: string; lines?: string[]; askName?: boolean; name?: string }, { file: LocalFile; name: string }];
  location: [{ maxAgeSec?: number }, { lat: number; lng: number; accuracy: number; at: string }];
  "push.register": [Record<string, never>, { provider: string; token: string }];
  "queue.enqueue": [{ action: QueueAction; body: unknown; files?: string[]; label: string; here?: boolean }, { clientId: string }];
  "queue.list": [Record<string, never>, { items: QueueItem[] }];
  "queue.retry": [{ clientId?: string }, Record<string, never>];
  "queue.remove": [{ clientId: string }, Record<string, never>];
  "app.openSettings": [{ screen: "app" | "location" | "camera" }, Record<string, never>];
  "app.checkUpdate": [Record<string, never>, { available: string | null }];
  "app.installUpdate": [Record<string, never>, Record<string, never>];
};
export type BridgeMethod = keyof Methods;

export type BridgeEvents = {
  "scan.result": { session: string; text: string; format: ScanKind; at: string };
  "scan.closed": { session: string; reason: "done" | "cancelled" | "stopped" };
  "queue.changed": { waiting: number; sending: number; refused: number; lastSentAt: string | null };
  "queue.sent": { clientId: string; action: QueueAction; result: unknown };
  "queue.refused": { clientId: string; action: QueueAction; error: QueueItem["error"] };
  network: { online: boolean };
  "app.resume": Record<string, never>;
};

type Native = { protocol(): string; call(id: string, method: string, argsJson: string): void };
type Win = {
  GoldApp?: Native;
  __goldApp?: (id: string, replyJson: string) => void;
  __goldAppEvent?: (name: string, dataJson: string) => void;
};
const win = (): Win | null => (typeof window === "undefined" ? null : (window as unknown as Win));

/** the page is inside the shell and the shell speaks a protocol this page knows */
export function inApp(): boolean {
  const g = win()?.GoldApp;
  if (!g || typeof g.call !== "function") return false;
  try {
    return Number(g.protocol()) === BRIDGE_PROTOCOL;
  } catch {
    return false;
  }
}

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: BridgeError) => void }>();
const listeners = new Map<string, Set<(data: never) => void>>();
let seq = 0;
let installed = false;

/** parse one reply / event (exported for tests) */
export function parseJson(text: unknown): unknown {
  if (typeof text !== "string" || !text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function install() {
  const w = win();
  if (!w || installed) return;
  installed = true;
  w.__goldApp = (id, replyJson) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    const reply = parseJson(replyJson) as { ok?: boolean; result?: unknown; error?: { code?: unknown; message?: unknown } };
    if (reply.ok === true) p.resolve(reply.result ?? {});
    else p.reject(new BridgeError(errorCode(reply.error?.code), typeof reply.error?.message === "string" ? reply.error.message : undefined));
  };
  w.__goldAppEvent = (name, dataJson) => {
    const set = listeners.get(name);
    if (!set) return;
    const data = parseJson(dataJson) as never;
    for (const fn of [...set]) {
      try {
        fn(data);
      } catch {
        /* a listener's error never reaches the shell */
      }
    }
  };
}

/** one call to the shell; rejects with BridgeError("not_supported") outside the app */
export function call<M extends BridgeMethod>(method: M, args: Methods[M][0] = {} as Methods[M][0]): Promise<Methods[M][1]> {
  if (!inApp()) return Promise.reject(new BridgeError("not_supported", "not in the app"));
  install();
  const id = `c${++seq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    try {
      win()!.GoldApp!.call(id, method, JSON.stringify(args ?? {}));
    } catch (e) {
      pending.delete(id);
      reject(new BridgeError("internal", e instanceof Error ? e.message : String(e)));
    }
  });
}

/** listen to a shell event; returns the unsubscribe */
export function on<E extends keyof BridgeEvents>(name: E, fn: (data: BridgeEvents[E]) => void): () => void {
  install();
  const set = listeners.get(name) ?? new Set();
  set.add(fn as (data: never) => void);
  listeners.set(name, set);
  return () => set.delete(fn as (data: never) => void);
}

/** queue an action: in the app the shell keeps it until sent (also offline); in a browser it is sent now (§7) */
export async function enqueue(input: Methods["queue.enqueue"][0]): Promise<{ clientId: string; sent?: { ok: boolean; status: number; body: unknown } }> {
  if (inApp()) return call("queue.enqueue", input);
  const clientId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `w${Date.now()}${Math.random().toString(16).slice(2)}`;
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new BridgeError("offline");
  const res = await fetch("/api/app/action", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goldapp-protocol": String(BRIDGE_PROTOCOL) },
    body: JSON.stringify({ clientId, action: input.action, at: new Date().toISOString(), here: null, files: input.files ?? [], body: input.body ?? {} }),
  });
  return { clientId, sent: { ok: res.ok, status: res.status, body: parseJson(await res.text()) } };
}

/** for tests only: forget the installed handlers and pending calls */
export function resetBridgeForTests() {
  pending.clear();
  listeners.clear();
  installed = false;
  seq = 0;
}
