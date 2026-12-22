/**
 * The one app (the owner 2.12; docs/specs/one-app-bridge.md §5): the site endpoints the Android shell calls, /api/app/*.
 * Protocol 1. GET /api/app/config (S1); POST /api/app/action, idempotent by the phone's clientId (table app_actions, migration 0330):
 * truck.load, ship.pallet, ship.carton (S2), receive.scan, notes.sign, pod.photo (S3); POST /api/app/upload (S3, table app_files).
 * Who is calling: a truck phone (Authorization: Bearer ndr_…, as /api/driver) or a signed-in user (the site's session cookie).
 * new_app off, or nobody: { newApp: false } and nothing else, so the shell stays v1.0.21.
 */
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { loadMember, MesError, plantHasModule, type Member } from "@/lib/mes/api/core";
import { moduleActive } from "@/lib/platform/module-registry";
import { mobileRoles } from "@/lib/mes/rules/mobile-roles";
import { APP_OFF, appConfig } from "@/lib/mes/rules/app-config";

type Deps = { userId?: () => Promise<string | null> };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

async function truckPlant(request: Request): Promise<{ plantId: string; phoneKind: string } | null | undefined> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return undefined;
  if (!/^ndr_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  const rows = await sql<{ plant_id: string; phone_kind: string }>`select plant_id, phone_kind from driver_devices where token_hash = ${await hashToken(token)} and revoked_at is null`;
  return rows[0] ? { plantId: rows[0].plant_id, phoneKind: rows[0].phone_kind } : null;
}

async function sessionUser(deps: Deps): Promise<string | null> {
  if (deps.userId) return deps.userId();
  try {
    const { getSessionUser } = await import("@/lib/auth/verify.server");
    return (await getSessionUser())?.id ?? null;
  } catch {
    return null;
  }
}

async function config(request: Request, deps: Deps): Promise<Response> {
  // A signed-in session decides first (the owner 2.12, "כניסת משתמש"): a phone that still carries an old, revoked or valid truck token
  // must not stay in truck mode / 401 once its owner signed in as a user. A truck-only request (no session) is unchanged.
  const userId = await sessionUser(deps);
  if (userId) {
    const member = await loadMember(userId);
    // a trial plant and a supplier's user have no app (one-app.md §3)
    if (member && !member.trial && !member.partnerId) return json(appConfig({ newApp: moduleActive(member, "new_app"), mode: "user", roles: mobileRoles(member, member.machines), lang: member.lang }));
    return json(APP_OFF);
  }
  const plant = await truckPlant(request);
  if (plant === null) return json(APP_OFF, 401);
  if (plant) return json(appConfig({ newApp: await plantHasModule(plant.plantId, "new_app"), mode: "truck", roles: [], companyDevice: plant.phoneKind === "vehicle" }));
  return json(APP_OFF);
}

/** an answer of one action: the HTTP status and the body (bridge §5.3) */
type Answer = { status: number; body: Record<string, unknown> };
const done = (result: unknown): Answer => ({ status: 200, body: { ok: true, result } });
const refused = (code: string, message: string): Answer => ({ status: 422, body: { ok: false, code, message } });
const askFor = (message: string, ask: Record<string, unknown>): Answer => ({ status: 409, body: { ok: false, code: "ask", message, ask } });

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** the actions of protocol 1 that this stage runs; each calls the same core as the site's own screen */
type AppFile = { fileId: string; mime: string; kind: string; dataUrl: string };
const RUNNERS: Record<string, (member: Member, body: Record<string, unknown>, files: AppFile[], at: string | null) => Promise<Answer>> = {
  "truck.load": async (member, b) => {
    const { scanOntoTruckCore } = await import("@/lib/mes/api/mobile");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(text(b.day, 10)) ? text(b.day, 10) : (await import("@/lib/mes/rules/dates")).israelYmd();
    const r = await scanOntoTruckCore(member, { day, deviceId: text(b.deviceId, 80), code: text(b.code, 300), force: b.force === true });
    if (r.ok) return done(r);
    if (r.reason === "not_found") return refused("not_found", "המשטח לא נמצא");
    if (r.reason === "pick") return askFor("מספר פקע: בוחרים משטח", { kind: "pick", jobNo: r.jobNo ?? "", pallets: r.pallets ?? [] });
    return askFor("ההזמנה לא בסידור של המשאית. להעמיס בכל זאת?", { kind: "not_planned", jobNo: r.jobNo ?? "", customer: r.customer ?? "" });
  },
  "ship.pallet": async (member, b) => {
    const { requireScanner, samePalletCore, scanPalletCore } = await import("@/lib/mes/api/ship-scan");
    requireScanner(member);
    const r = await scanPalletCore(member, { code: text(b.code, 80), samePlace: b.samePlace === true });
    if (r.kind === "pick" || r.kind === "place" || r.kind === "addressPick" || r.kind === "fixclosed") return askFor("נדרשת בחירה במסך", r as unknown as Record<string, unknown>);
    // "שלט נוסף על אותו משטח" (the owner 2.12): the link rides on the scan itself, so the queue never sends it before its pallet. The pallet is in the
    // draft either way; a refused link comes back beside it (samePallet.error) and the person decides on the screen.
    const samePalletAs = text(b.samePalletAs, 80);
    if (r.kind === "added" && samePalletAs) {
      try {
        await samePalletCore(member, { woNo: samePalletAs, withWoNo: r.woNo });
        return done({ ...r, samePallet: { ok: true, with: samePalletAs } });
      } catch (e) {
        if (!(e instanceof MesError)) throw e;
        return done({ ...r, samePallet: { ok: false, with: samePalletAs, error: e.message } });
      }
    }
    return done(r);
  },
  "ship.carton": async (member, b) => {
    const { requireScanner } = await import("@/lib/mes/api/ship-scan");
    const { scanCartonCore } = await import("@/lib/mes/api/ship-cartons");
    requireScanner(member);
    return done(await scanCartonCore(member, { code: text(b.code, 400) }));
  },
  "receive.scan": async (member, b, files) => {
    const photo = files[0];
    if (!photo) return refused("photo_required", "צריך צילום של תעודת הספק");
    const { appReceive } = await import("@/lib/mes/app-receive-hook");
    const pallets = (Array.isArray(b.pallets) ? b.pallets : []).slice(0, 200).map((x) => {
      const p = objOf(x);
      return { lineId: Number(p.lineId) || 0, qty: Number(p.qty), label: text(p.label, 80), lot: text(p.lot, 40) };
    });
    return done(await appReceive(member, { poNumber: Number(b.poNumber) || 0, supplierKey: text(b.supplierKey, 20), pallets, noteNumber: text(b.noteNumber, 40), photo: photo.dataUrl, note: text(b.note, 300) }));
  },
  "notes.sign": async (member, b, files) => {
    const sig = files[0];
    if (!sig || sig.mime !== "image/png") return refused("signature_required", "צריך חתימה");
    const { findNoteId } = await import("@/lib/mes/api/sign-many");
    const { signNotesCore } = await import("@/lib/mes/sign-many.server");
    const sql = await getSql();
    const codes = (Array.isArray(b.codes) ? b.codes : []).slice(0, 21).map((c) => text(c, 200)).filter(Boolean);
    const ids: string[] = [];
    for (const c of codes) {
      const id = await findNoteId(sql, member.plantId, c);
      if (!id) return refused("not_found", `התעודה ${c} לא נמצאה`);
      ids.push(id);
    }
    const png = sig.dataUrl.replace(/^data:image\/png;base64,/, "");
    return done(await signNotesCore(member, { ids: [...new Set(ids)], signer: text(b.name, 120), png }));
  },
  "pod.photo": async (member, b, files, at) => {
    if (!files.length) return refused("photo_required", "צריך צילום");
    const kind = b.kind === "paper" ? "paper" : "pod";
    const { canSignNotes } = await import("@/lib/mes/rules/roles");
    if (!canSignNotes(member, member.machines)) throw new MesError("צילום מסירה — למי שחותם על תעודות במחסן");
    const { findNoteId } = await import("@/lib/mes/api/sign-many");
    const id = await findNoteId(await getSql(), member.plantId, text(b.code, 200) || text(b.deliveryId, 80));
    if (!id) return refused("not_found", "התעודה לא נמצאה");
    const { addNotePhoto } = await import("@/lib/mes/driver-app.server");
    let added = 0;
    for (const [i, f] of files.entries()) {
      // each photo of the action is its own row: the action's time + its place in the list
      if (await addNotePhoto(member.plantId, id, f.dataUrl, kind, `${at ?? new Date().toISOString()}#${i}`, { by: member.displayName, folder: "app", proofKind: "office" })) added += 1;
    }
    return done({ deliveryId: id, added });
  },
};

/** the files an action names, of this plant only; null when one is missing */
async function loadFiles(plantId: string, ids: string[]): Promise<AppFile[] | null> {
  if (!ids.length) return [];
  const sql = await getSql();
  const rows = await sql<{ file_id: string; mime: string; kind: string; stored: string }>`select file_id, mime, kind, stored from app_files where plant_id = ${plantId} and file_id = any(${ids}::text[])`;
  const byId = new Map(rows.map((r) => [r.file_id, r]));
  const out: AppFile[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) return null;
    let dataUrl = r.stored;
    if (r.stored.startsWith("blob:")) {
      const { readStored } = await import("@/lib/mes/files/blob.server");
      const got = await readStored(r.stored);
      if (!got) return null;
      dataUrl = `data:${r.mime};base64,${got.bytes.toString("base64")}`;
    }
    out.push({ fileId: r.file_id, mime: r.mime, kind: r.kind, dataUrl });
  }
  return out;
}

export const MAX_UPLOAD = 4 * 1024 * 1024;
const KINDS = new Set(["photo", "document", "signature"]);
const sniff = (b: Buffer) => (b.length > 8 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "image/png" : "");

/** POST /api/app/upload (bridge §5.2): raw bytes; the same local id again returns the same fileId */
async function upload(request: Request, deps: Deps): Promise<Response> {
  if (request.headers.get("authorization")) return json({ ok: false, code: "user_only" }, 422);
  const userId = await sessionUser(deps);
  if (!userId) return json({ ok: false, code: "signed_out" }, 401);
  const member = await loadMember(userId);
  if (!member || member.trial || member.partnerId || !moduleActive(member, "new_app")) return json({ ok: false, code: "not_found" }, 404);
  const local = (request.headers.get("x-goldapp-file") ?? "").replace(/^local:/, "").trim();
  const kind = (request.headers.get("x-goldapp-kind") ?? "").trim();
  if (!/^[0-9A-Za-z-]{8,64}$/.test(local) || !KINDS.has(kind)) return json({ ok: false, code: "bad_headers" }, 400);
  const sql = await getSql();
  const known = (await sql<{ file_id: string }>`select file_id from app_files where plant_id = ${member.plantId} and local_id = ${local}`)[0];
  if (known) return json({ fileId: known.file_id });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD) return json({ ok: false, code: "too_big" }, 413);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (!bytes.length) return json({ ok: false, code: "empty" }, 400);
  if (bytes.length > MAX_UPLOAD) return json({ ok: false, code: "too_big" }, 413);
  // the type is what the bytes are, not what the header says
  const mime = sniff(bytes);
  if (!mime) return json({ ok: false, code: "bad_type" }, 415);
  const { saveBytes } = await import("@/lib/mes/files/blob.server");
  const stored = (await saveBytes(member.plantId, "app", bytes, mime)) ?? `data:${mime};base64,${bytes.toString("base64")}`;
  const fileId = `f_${crypto.randomUUID().replace(/-/g, "")}`;
  const got = await sql<{ file_id: string }>`
    insert into app_files (plant_id, local_id, file_id, kind, mime, bytes, stored, actor)
    values (${member.plantId}, ${local}, ${fileId}, ${kind}, ${mime}, ${bytes.length}, ${stored}, ${member.userId})
    on conflict (plant_id, local_id) do nothing returning file_id
  `;
  if (got[0]) return json({ fileId });
  // two uploads of the same file at once: the first one's id
  const first = (await sql<{ file_id: string }>`select file_id from app_files where plant_id = ${member.plantId} and local_id = ${local}`)[0];
  return json({ fileId: first?.file_id ?? fileId });
}

type ActionRow = { status: number; response: Record<string, unknown> | null };

async function action(request: Request, deps: Deps): Promise<Response> {
  if (request.headers.get("authorization")) return json({ ok: false, code: "user_only", message: "פעולות מהאפליקציה בשלב זה רק למשתמש מחובר" }, 422);
  const userId = await sessionUser(deps);
  if (!userId) return json({ ok: false, code: "signed_out" }, 401);
  const member = await loadMember(userId);
  if (!member || member.trial || member.partnerId || !moduleActive(member, "new_app")) return json({ ok: false, code: "not_found" }, 404);
  let input: Record<string, unknown>;
  try {
    input = objOf(JSON.parse(await request.text()));
  } catch {
    return json({ ok: false, code: "bad_json" }, 400);
  }
  const clientId = text(input.clientId, 64);
  const name = text(input.action, 40);
  if (!/^[0-9A-Za-z-]{8,64}$/.test(clientId)) return json({ ok: false, code: "bad_client_id" }, 400);
  const run = RUNNERS[name];
  if (!run) return json({ ok: false, code: "not_found" }, 404);
  const at = text(input.at, 40);
  const clientAt = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
  const here = input.here && typeof input.here === "object" ? JSON.stringify(input.here).slice(0, 500) : null;
  const sql = await getSql();
  const fileIds = (Array.isArray(input.files) ? input.files : []).slice(0, 6).map((f) => text(f, 80));
  const files = await loadFiles(member.plantId, fileIds);
  if (!files) return json({ ok: false, code: "file_lost", message: "קובץ שצורף לא נמצא באתר" }, 422);
  // the claim: the first request writes status 0; a replay finds the row (same plant only) and gets the stored answer
  const claimed = await sql<{ client_id: string }>`
    insert into app_actions (plant_id, client_id, action, actor, client_at, here)
    values (${member.plantId}, ${clientId}, ${name}, ${member.userId}, ${clientAt}, ${here}::jsonb)
    on conflict (plant_id, client_id) do nothing returning client_id
  `;
  // a claim left at 0 by a request that died (the function was cut off) is taken again after 2 minutes
  const retaken = claimed[0]
    ? claimed
    : await sql<{ client_id: string }>`
        update app_actions set created_at = now() where plant_id = ${member.plantId} and client_id = ${clientId} and status = 0 and created_at < now() - interval '2 minutes' returning client_id
      `;
  if (!retaken[0]) {
    const row = (await sql<ActionRow>`select status, response from app_actions where plant_id = ${member.plantId} and client_id = ${clientId}`)[0];
    if (!row || row.status === 0) return new Response(JSON.stringify({ ok: false, code: "running" }), { status: 429, headers: { "content-type": "application/json; charset=utf-8", "retry-after": "5", "cache-control": "no-store" } });
    return json(row.response ?? {}, row.status);
  }
  let answer: Answer;
  try {
    answer = await run(member, objOf(input.body), files, clientAt);
  } catch (e) {
    if (!(e instanceof MesError)) {
      // not a rule's refusal: free the claim, so the phone's retry runs it again
      await sql`delete from app_actions where plant_id = ${member.plantId} and client_id = ${clientId} and status = 0`;
      throw e;
    }
    answer = refused("refused", e.message);
  }
  await sql`update app_actions set status = ${answer.status}, response = ${JSON.stringify(answer.body)}::jsonb, answered_at = now() where plant_id = ${member.plantId} and client_id = ${clientId}`;
  return json(answer.body, answer.status);
}

export async function handleAppApi(request: Request, action_: string, deps: Deps = {}): Promise<Response> {
  if (action_ === "config" && request.method === "GET") return config(request, deps);
  if (action_ === "action" && request.method === "POST") return action(request, deps);
  if (action_ === "upload" && request.method === "POST") return upload(request, deps);
  return json({ ok: false, code: "not_found" }, 404);
}
