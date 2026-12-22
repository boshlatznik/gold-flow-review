/**
 * סריקת משטחים לתעודת משלוח (משתמש, 19.10.2026) — מסך טלפון למחסנאי.
 * מצלמה למעלה (סריקה רציפה), מתחת הטיוטות החיות, אחת לכל הזמנה (בעלים 9.11); כל סריקה — ירוק + צליל (נכנס) או אדום + רטט עם הסיבה (נדחה).
 * הטיוטות בשרת (api/ship-scan): סגירת הדפדפן לא מוחקת אותן. "אשר והפק" — תעודה על מה שנסרק בטיוטה הזו.
 */
import { CustomerOrder } from "@/components/customer-order";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Keyboard, Layers, Package, PenLine, Trash2, X, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarButton, Note, Shell, TextInput, useProfile } from "@/components/mes-ui";
import { CameraScan } from "@/components/camera-scan";
import { TrucksWhereLink } from "@/components/trucks-where-link";
import { heNum } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";
import type { AutoMailOutcome } from "@/lib/mes/rules/note-mail";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { useNoteOfficePrint } from "@/components/note-print";
import { canOpen, canSignNotes, hasRole } from "@/lib/mes/rules/roles";
import { scanKind } from "@/lib/mes/rules/ship-cartons";
import { parsePalletCode } from "@/lib/mes/rules/ship-scan";
import { SignNotes } from "@/components/sign-notes";
import { cancelScanDraft, confirmScanDraft, getScanDrafts, mySupplierNotes, palletName, removeScanCarton, removeScanPallet, reopenPallet, reopenScanDraft, palletClaimOf, samePallet, scanCarton, scanPallet, sendScanToOffice, type PalletClaim, type ScanDraft, type ScanReply, type SupplierNote } from "@/lib/mes/api";
import { buzz, claimMessage } from "@/lib/mes/rules/ship-claim";
import { startPolling } from "@/lib/poll";

export const Route = createFileRoute("/_app/ship-scan")({
  component: ShipScanPage,
});

type Flash = { ok: boolean; text: string } | null;

/** צליל קצר: גבוה — נכנס, נמוך — נדחה */
function beep(ok: boolean) {
  try {
    const Ctx = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)!;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 1046 : 220;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.3));
    osc.onended = () => void ctx.close();
  } catch {
    // בלי שמע — רק הצבע
  }
}

function ShipScanPage() {
  const { t, server } = useT();
  const [drafts, setDrafts] = useState<ScanDraft[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState<Flash>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [pick, setPick] = useState<Extract<ScanReply, { kind: "pick" }> | null>(null);
  const [place, setPlace] = useState<Extract<ScanReply, { kind: "place" }> | null>(null);
  const [addr, setAddr] = useState<Extract<ScanReply, { kind: "addressPick" }> | null>(null);
  const [fixed, setFixed] = useState<Extract<ScanReply, { kind: "fixclosed" }> | null>(null);
  const [reopenWhy, setReopenWhy] = useState("");
  const [need, setNeed] = useState<{ scanId: string; weights: { itemCode: string; description: string }[]; hsCode: boolean } | null>(null);
  const [done, setDone] = useState<{ id: string; docNo: string; autoMail?: AutoMailOutcome } | null>(null);
  const [askCancel, setAskCancel] = useState("");
  const busyRef = useRef(false);
  /** המשטחים שסומנו ברשימת הפקע (LOGIX-PARTIAL): מוסיפים אותם יחד */
  const [chosen, setChosen] = useState<string[]>([]);
  // ספק חיצוני (בעלים 10.11): במקום "אשר והפק" — "סיימתי, שלח למשרד", ורשימת התעודות שלו
  const profile = useProfile();
  const supplier = Boolean(profile.partnerId);
  // חתימה על כמה תעודות (בעלים 12.11.2026): מנהל המחסן, מאותו מקום שבו הוא סורק משטחים
  const canSign = canSignNotes(profile, profile.machines ?? []);
  const canFix = !profile.partnerId && hasRole(profile, "production", "admin");
  const [fixLink, setFixLink] = useState(false);
  /** the claim that holds the last refused pallet (holder, time, open it); "open" shows the draft's pallets in place for whoever can't open /ship */
  const [claim, setClaim] = useState<PalletClaim | null>(null);
  const [claimOpen, setClaimOpen] = useState(false);
  const canOffice = canOpen(profile, "/ship");
  // two signs on one physical pallet (the owner 2.12): the last pallet that entered a draft; "שלט נוסף על אותו משטח" links the next one to it
  const [lastWo, setLastWo] = useState("");
  const [linkFrom, setLinkFrom] = useState("");
  const linkRef = useRef("");
  linkRef.current = linkFrom;
  const [linked, setLinked] = useState<{ woNo: string } | null>(null);
  // the button's two ways (the owner 14.12): tick tags already scanned from the list, or scan the next one
  const [sameSheet, setSameSheet] = useState<string[] | null>(null);
  const [camWake, setCamWake] = useState(0);
  // the drafts as the scan callback sees them: a sign already in my draft links on the second scan instead of "כבר נסרק" (the owner 13.12)
  const draftsRef = useRef<ScanDraft[]>([]);
  // שלוש לשוניות באותו כפתור (בעלים 16.11.2026: "תוסיף באותו כפתור של סריקה קיים גם את האפשרות לחתימה (ומרוכזת)"):
  // משטחים, קרטונים בלי שלט משטח, וחתימה. מה שנסרק עובר ללשונית שלו לבד: קרטון, תעודה, או משטח
  const [tab, setTab] = useState<"pallets" | "cartons" | "sign">("pallets");
  const [noteIn, setNoteIn] = useState<{ code: string; at: number } | null>(null);
  const [notes, setNotes] = useState<SupplierNote[]>([]);

  const loadNotes = useCallback(() => {
    if (!supplier) return;
    void mySupplierNotes().then((res) => res.ok && setNotes(res.data));
  }, [supplier]);

  useEffect(() => {
    const first = () =>
      void getScanDrafts().then((res) => {
        if (res.ok) setDrafts(res.data);
        else setError(server(res.error));
        setLoaded(true);
      });
    if (!supplier) {
      first();
      loadNotes();
      return;
    }
    // המשרד מאשר בזמן שהמסך פתוח: הטיוטה נעלמת והתעודה מופיעה ברשימה. startPolling: רק כשהלשונית מוצגת (מפרט 03a)
    let firstDone = false;
    return startPolling(() => {
      if (!firstDone) {
        firstDone = true;
        first();
      } else void getScanDrafts().then((res) => res.ok && setDrafts(res.data));
      loadNotes();
    }, 30_000);
  }, [supplier, loadNotes]);

  async function send(scanId: string, back = false) {
    setBusy(true);
    setError("");
    const res = back ? await reopenScanDraft({ data: { scanId } }) : await sendScanToOffice({ data: { scanId } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    setDrafts(res.data);
    setFlash(null);
    loadNotes();
  }

  const show = useCallback((ok: boolean, text: string, held: PalletClaim | null = null) => {
    setFlash({ ok, text });
    setFixLink(false);
    setClaim(held);
    setClaimOpen(false);
    beep(ok);
    // a different vibration for a pallet held by another claim than for any other refusal (rules/ship-claim.ts BUZZ)
    if (!ok) buzz(held ? "claimed" : "bad");
  }, []);
  draftsRef.current = drafts;
  /** two signs already in my draft on one physical pallet: from the scan (second sign scanned again) or from the rows of the draft */
  const linkPallets = useCallback(
    async (from: string, to: string) => {
      setLinkFrom("");
      busyRef.current = true;
      setBusy(true);
      const r = await samePallet({ data: { woNo: from, withWoNo: to, undo: false } });
      busyRef.current = false;
      setBusy(false);
      if (!r.ok) return show(false, server(r.error));
      setDrafts(r.data);
      setLinked({ woNo: to });
      show(true, t("ss.samePalletDone", { a: server(palletName(from)), b: server(palletName(to)) }));
    },
    [show, server, t],
  );
  /** several tags already in one draft onto one pallet: the first one's number goes to every other (samePalletCore, one pair at a time) */
  const joinMany = useCallback(
    async (list: string[]) => {
      if (list.length < 2) return;
      busyRef.current = true;
      setBusy(true);
      const failed: string[] = [];
      let last: ScanDraft[] | null = null;
      for (const other of list.slice(1)) {
        const r = await samePallet({ data: { woNo: list[0]!, withWoNo: other, undo: false } });
        if (r.ok) last = r.data;
        else failed.push(`${server(palletName(other))}: ${server(r.error)}`);
      }
      busyRef.current = false;
      setBusy(false);
      if (last) setDrafts(last);
      setSameSheet(null);
      if (failed.length) return show(false, failed.join(" · "));
      setLinked({ woNo: list[list.length - 1]! });
      show(true, t("ss.sameJoined", { n: heNum(list.length) }));
    },
    [show, server, t],
  );
  const unlinkPallet = useCallback(
    async (woNo: string) => {
      const r = await samePallet({ data: { woNo, withWoNo: "", undo: true } });
      if (!r.ok) return show(false, server(r.error));
      setDrafts(r.data);
      setLinked(null);
      show(true, t("ss.samePalletUndone"));
    },
    [show, server, t],
  );
  const claimText = useCallback(
    (c: PalletClaim) => {
      const m = claimMessage(c);
      return t(m.key, { ...m.vars, pallet: server(palletName(c.pallet)), who: server(m.vars.who) });
    },
    [server, t],
  );

  const submit = useCallback(
    async (code: string, samePlace = false, pick?: Record<string, string>) => {
      if (busyRef.current) return;
      const kind = scanKind(code);
      if (kind === "note" && canSign) {
        setTab("sign");
        setNoteIn({ code, at: Date.now() });
        return;
      }
      if (kind === "box" && !supplier) {
        setTab("cartons");
        busyRef.current = true;
        setBusy(true);
        const res = await scanCarton({ data: { code } });
        busyRef.current = false;
        setBusy(false);
        if (!res.ok) return show(false, server(res.error));
        setDrafts(res.data.drafts);
        setDone(null);
        return show(true, server(res.data.text));
      }
      setTab("pallets");
      // "שלט נוסף על אותו משטח" and the sign scanned is already in my draft (the worker scanned both signs first, the owner 13.12):
      // link the two now; scanPallet would only answer "כבר נסרק" and the link was lost
      const from = linkRef.current;
      const code0 = from ? parsePalletCode(code) : null;
      if (from && code0 && "woNo" in code0 && code0.woNo !== from && draftsRef.current.some((d) => d.pallets.some((p) => p.woNo === code0.woNo))) {
        await linkPallets(from, code0.woNo);
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setPick(null);
      const res = await scanPallet({ data: { code, samePlace, ...(pick ? { pick } : {}) } });
      busyRef.current = false;
      setBusy(false);
      if (!res.ok) {
        // held by another claim (a note, an office draft, another worker's draft): who, since when, and open it. Asked only after a refusal
        const held = await palletClaimOf({ data: { code } });
        if (held.ok && held.data) return show(false, claimText(held.data), held.data);
        return show(false, server(res.error));
      }
      const reply = res.data;
      if (reply.kind === "added") {
        setDrafts(reply.drafts);
        setPlace(null);
        setAddr(null);
        setDone(null);
        const name = server(palletName(reply.woNo));
        const added = reply.draft.orderNo ? t("ss.addedTo", { name, order: reply.draft.orderNo }) : t("ss.added", { name });
        // ספק חיצוני "ישר ללקוח" בלי רישום של הספק: נלקח כנשאר במפעל (בעלים 26.11)
        // מחסן סופרמרקט (בעלים 29.11): המשיכה נרשמה בסריקה; משטח ותיק יותר של ההזמנה עוד במחסן — הערה, לא חוסם
        const older = reply.older?.length ? ` · ${t("ss.olderPallet", { list: reply.older.map((n) => server(palletName(n))).join(", ") })}` : "";
        setLastWo(reply.woNo);
        setLinked(null);
        if (from) {
          setLinkFrom("");
          const r = await samePallet({ data: { woNo: from, withWoNo: reply.woNo, undo: false } });
          if (!r.ok) return show(false, `${added} · ${server(r.error)}`);
          setDrafts(r.data);
          setLinked({ woNo: reply.woNo });
          return show(true, t("ss.samePalletDone", { a: server(palletName(from)), b: name }));
        }
        // marked at the station as on one pallet with a sign already in this draft: linked by itself (the owner 13.12)
        if (reply.mates?.length) return show(true, `${added} · ${t("ss.samePalletDone", { a: reply.mates.map((n) => server(palletName(n))).join(", "), b: name })}`);
        // המשטח חזר מהספק (נסרק במפעל, הבעלים 7.12): כמה ירד מהספק
        const backed = reply.backed ? `${t("ext.backDone", { name, n: heNum(reply.backed.qty), supplier: server(reply.backed.partnerName) })} · ` : "";
        return show(true, backed + (reply.kept ? `${t("ext.keptHere", { name, n: heNum(reply.kept.qty), supplier: server(reply.kept.partnerName) })} · ${added}` : added) + older);
      }
      if (reply.kind === "pick") {
        setChosen([]);
        return setPick(reply);
      }
      // ספק חיצוני: המשטח עבר לספק (או כבר היה שם), או סירוב בקוד — הודעה בצבע ובמלל מתורגם, בלי טיוטה
      if (reply.kind === "ext") {
        const name = server(palletName(reply.woNo));
        return show(true, t(reply.already ? "ext.scanAlready" : "ext.scanned", { name, supplier: server(reply.partnerName) }));
      }
      if (reply.kind === "extReturn") {
        const name = server(palletName(reply.woNo));
        return show(true, t(reply.already ? "ext.returnAlready" : reply.done ? "ext.returnDone" : "ext.returnPart", { name, supplier: server(reply.partnerName), n: heNum(reply.returned), of: heNum(reply.of) }));
      }
      if (reply.kind === "extRefused") {
        const key = { unrouted: "ext.refUnrouted", inhouse: "ext.refInhouse", direct: "ext.refDirect", wrongsupplier: "ext.refWrongSupplier" }[reply.code];
        const name = server(palletName(reply.woNo));
        // "ישר ללקוח" שהספק כבר טיפל בו: ההודעה אומרת איפה
        show(false, reply.code === "direct" && reply.where ? t(`ext.refDirectAt.${reply.where}` as "ext.refDirectAt.note", { name, ref: server(reply.ref ?? "") }) : t(key as "ext.refInhouse", { name }));
        // מנהל (ייצור / אדמיניסטרציה / בעלים): קישור לתיקון הניתוב באתר (בעלים 26.11)
        return setFixLink(canFix);
      }
      if (reply.kind === "fixclosed") {
        setFixed(reply);
        setReopenWhy("");
        return;
      }
      if (reply.kind === "addressPick") return setAddr(reply);
      setPlace(reply);
    },
    [show, server, t, canSign, supplier, canFix, claimText, linkPallets],
  );

  /** הוספת המשטחים שסומנו, אחד אחרי השני (אותה סריקה כמו לכל משטח). סירוב של אחד לא עוצר את האחרים; יעד אחר — עוצרים ושואלים */
  async function addChosen() {
    if (!pick || busyRef.current) return;
    const list = pick.pallets.filter((p) => chosen.includes(p.woNo) && !p.state);
    busyRef.current = true;
    setBusy(true);
    let added = 0;
    const refused: string[] = [];
    let older: string[] = [];
    for (const p of list) {
      const res = await scanPallet({ data: { code: p.woNo, samePlace: added > 0 } });
      if (!res.ok) {
        refused.push(`${server(palletName(p.woNo))}: ${server(res.error)}`);
        continue;
      }
      const reply = res.data;
      if (reply.kind === "added") {
        added += 1;
        setDrafts(reply.drafts);
        older = reply.older?.length ? reply.older : older;
        continue;
      }
      if (reply.kind === "place") {
        busyRef.current = false;
        setBusy(false);
        setPick(null);
        setPlace(reply);
        return;
      }
      if (reply.kind === "addressPick") {
        busyRef.current = false;
        setBusy(false);
        setPick(null);
        setAddr(reply);
        return;
      }
      refused.push(server(palletName(p.woNo)));
    }
    busyRef.current = false;
    setBusy(false);
    setPick(null);
    setChosen([]);
    setDone(null);
    const olderText = older.length ? ` · ${t("ss.olderPallet", { list: older.map((n) => server(palletName(n))).join(", ") })}` : "";
    show(refused.length === 0, `${t("ss.addedMany", { n: heNum(added), of: heNum(list.length) })}${olderText}${refused.length ? ` · ${refused.join(" · ")}` : ""}`);
  }

  async function reopen() {
    if (!fixed) return;
    setBusy(true);
    const res = await reopenPallet({ data: { woId: fixed.woId, reason: reopenWhy } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    const name = server(palletName(fixed.woNo));
    setFixed(null);
    show(true, t("ss.reopened", { name }));
  }

  async function removeBox(boxId: string) {
    const res = await removeScanCarton({ data: { boxId } });
    if (res.ok) setDrafts(res.data);
    else setError(server(res.error));
  }

  async function remove(woId: string) {
    const res = await removeScanPallet({ data: { woId } });
    if (res.ok) setDrafts(res.data);
    else setError(server(res.error));
  }

  async function cancel(scanId: string) {
    setAskCancel("");
    const res = await cancelScanDraft({ data: { scanId } });
    if (res.ok) {
      setDrafts((all) => all.filter((d) => d.id !== scanId));
      setFlash(null);
    } else setError(server(res.error));
  }

  const notePrint = useNoteOfficePrint();
  // הטיוטות של הלשונית: קרטונים בלשונית הקרטונים, משטחים בלשונית המשטחים
  const shown = drafts.filter((d) => (tab === "cartons" ? d.mode === "cartons" : d.mode !== "cartons"));

  async function confirm(scanId: string, weights: Record<string, number> = {}, hsCode = "") {
    setBusy(true);
    setError("");
    const res = await confirmScanDraft({ data: { weights, hsCode, scanId } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    if (res.data.kind === "need") return setNeed({ ...res.data, scanId });
    setNeed(null);
    setDrafts((all) => all.filter((d) => d.id !== scanId));
    setFlash(null);
    setDone({ id: res.data.deliveryId, docNo: res.data.docNo, autoMail: res.data.autoMail });
    if (res.data.doc) notePrint.print(res.data.doc);
  }

  return (
    <Shell title={t("ss.title")} backTo={supplier ? "/" : "/ship"} hint={supplier ? t("ss.supplierHint") : t("ss.hint")}>
      {notePrint.stage}
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <Note text={error} />
        {!supplier ? <TrucksWhereLink /> : null}
        {done ? (
          <div className="rounded-xl border border-run-ink/30 bg-run p-4 text-run-ink" role="status">
            <p className="text-lg font-bold">{t("ss.issued", { no: done.docNo })}</p>
            {done.autoMail === "failed" || done.autoMail === "no-address" ? (
              <p className="mt-1 rounded-lg bg-card px-2 py-1 text-sm font-semibold text-ink" role="alert">
                {done.autoMail === "no-address" ? t("ship.autoMail.noAddress") : t("ship.autoMail.failed")}
              </p>
            ) : null}
            {notePrint.note ? <p className="mt-1 text-sm font-semibold">{notePrint.note}</p> : null}
            <Link to="/ship/$id" params={{ id: done.id }} search={notePrint.sent ? {} : { print: "1" }} className="mt-1 inline-block font-semibold underline">
              {notePrint.sent ? t("ss.openNote") : t("ss.toNote")}
            </Link>
          </div>
        ) : null}
        {!supplier ? (
          <div role="tablist" aria-label={t("ss.tabsAria")} className={`grid gap-1 rounded-xl bg-paper p-1 ${canSign ? "grid-cols-3" : "grid-cols-2"}`}>
            {(
              [
                ["pallets", t("ss.tabPallets"), <Layers key="p" className="size-5" aria-hidden />],
                ["cartons", t("ss.tabCartons"), <Package key="c" className="size-5" aria-hidden />],
                ...(canSign ? ([["sign", t("ss.tabSign"), <PenLine key="s" className="size-5" aria-hidden />]] as const) : []),
              ] as const
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`flex min-h-12 items-center justify-center gap-1.5 rounded-lg px-2 font-semibold ${tab === key ? "bg-card text-action-ink shadow-sm" : "text-muted"}`}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {tab === "cartons" ? <p className="text-sm text-muted">{t("ss.cartonsHint")}</p> : null}
        {tab === "sign" ? <SignNotes incoming={noteIn} /> : null}
        {tab !== "sign" ? <CameraScan wake={camWake} onCode={(code) => void submit(code)} paused={busy || Boolean(pick || place || need)} feedback={flash ? { tone: flash.ok ? "ok" : "bad", text: flash.text } : undefined} /> : null}
        {tab !== "sign" && flash ? (
          <p
            role="status"
            className={`flex items-center gap-2 rounded-xl px-4 py-3 text-lg font-bold ${flash.ok ? "bg-run text-run-ink" : "bg-hold text-hold-ink"}`}
          >
            {flash.ok ? <CheckCircle2 className="size-6 shrink-0" aria-hidden /> : <XCircle className="size-6 shrink-0" aria-hidden />}
            {flash.text}
          </p>
        ) : null}
        {tab !== "sign" && flash && !flash.ok && claim ? <ClaimBox claim={claim} open={claimOpen} onOpen={setClaimOpen} canOffice={canOffice} /> : null}
        {tab === "pallets" && !supplier && drafts.some((d) => d.mode !== "cartons" && d.pallets.some((p) => !p.loose)) ? (
          <div className="flex flex-wrap items-center gap-2">
            {linkFrom ? (
              <>
                <span className="rounded-xl bg-[#FDF4E2] px-3 py-2 text-sm font-bold text-[#93650C]">{t("ss.samePalletWaiting", { name: server(palletName(linkFrom)) })}</span>
                <button type="button" className="text-sm font-semibold text-muted underline" onClick={() => setLinkFrom("")}>{t("ss.samePalletCancel")}</button>
              </>
            ) : sameSheet ? null : (
              <BarButton type="button" disabled={busy} onClick={() => setSameSheet(lastWo ? [lastWo] : [])}>{t("ss.samePallet")}</BarButton>
            )}
            {linked && !linkFrom && !sameSheet ? (
              <button
                type="button"
                className="text-sm font-semibold text-muted underline"
                onClick={() => void unlinkPallet(linked.woNo)}
              >
                {t("ss.samePalletUndo")}
              </button>
            ) : null}
          </div>
        ) : null}
        {sameSheet && tab === "pallets" ? (
          <SameSheet
            drafts={drafts}
            picked={sameSheet}
            busy={busy}
            onPick={setSameSheet}
            onJoin={(list) => void joinMany(list)}
            onScanNext={(from) => {
              setSameSheet(null);
              setLinkFrom(from);
              setCamWake((n) => n + 1);
            }}
            onCancel={() => setSameSheet(null)}
          />
        ) : null}
        {tab !== "sign" && flash && !flash.ok && fixLink ? (
          <Link to="/ship" search={{ view: "ext" }} className="font-semibold underline">
            {t("ext.fixLink")}
          </Link>
        ) : null}
        <form
          className={`flex gap-2 ${tab === "sign" ? "hidden" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) void submit(typed.trim());
            setTyped("");
          }}
        >
          <TextInput dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t("ss.typeHolder")} aria-label={t("ss.typeAria")} />
          <BarButton type="submit" disabled={!typed.trim() || busy}>
            <Keyboard className="size-5" aria-hidden /> {t("ss.add")}
          </BarButton>
        </form>

        {pick ? (
          <section className="rounded-xl border border-line bg-card p-3" aria-label={t("ss.palletsOf", { no: pick.jobNo })}>
            <p className="mb-2 font-semibold">{t("ss.palletsWaiting", { no: pick.jobNo })}</p>
            {/* LOGIX-PARTIAL (הבעלים 30.11): המחסנאי בוחר כמה משטחים מהפקע (כולם או חלק) ומוסיף אותם יחד; השאר נשארים בממתין */}
            {pick.pallets.filter((p) => !p.state).length > 1 ? (
              <label className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="size-6"
                  checked={pick.pallets.filter((p) => !p.state).every((p) => chosen.includes(p.woNo))}
                  onChange={(e) => setChosen(e.target.checked ? pick.pallets.filter((p) => !p.state).map((p) => p.woNo) : [])}
                />
                {t("ss.pickAll")}
              </label>
            ) : null}
            <div className="grid grid-cols-1 gap-2">
              {pick.pallets.map((p) => (
                <label key={p.woId} className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-3 ${chosen.includes(p.woNo) ? "border-action bg-action-tint" : "border-line"} ${p.state ? "opacity-50" : ""}`}>
                  <span className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      className="size-6"
                      disabled={Boolean(p.state)}
                      checked={chosen.includes(p.woNo)}
                      onChange={(e) => setChosen((cur) => (e.target.checked ? [...cur, p.woNo] : cur.filter((x) => x !== p.woNo)))}
                      aria-label={server(palletName(p.woNo))}
                    />
                    <span className="font-bold">{server(palletName(p.woNo))}</span>
                  </span>
                  <span className="text-sm text-muted">{p.state ? server(p.state) : `${heNum(p.qty)} ${t("unit.units")}`}</span>
                </label>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <BarButton disabled={busy || !chosen.length} onClick={() => void addChosen()}>
                {t("ss.addChosen", { n: heNum(chosen.length) })}
              </BarButton>
              <BarButton tone="ghost" onClick={() => setPick(null)}>
                {t("common.close")}
              </BarButton>
            </div>
          </section>
        ) : null}

        {fixed ? (
          <section className="rounded-xl border border-hold bg-hold p-3 text-hold-ink" role="alertdialog" aria-label={t("ss.fixedAria")}>
            <p className="font-semibold">{t("ss.fixedClosed", { name: server(palletName(fixed.woNo)), date: fixed.closedAt })}</p>
            {fixed.onNotes.length ? <p className="mt-1 text-sm">{t("ss.fixedOnNote", { docs: fixed.onNotes.join(", ") })}</p> : null}
            {fixed.canReopen ? (
              <div className="mt-3 grid gap-2">
                <label className="grid gap-1 text-sm font-semibold">
                  {t("ss.reopenReason")}
                  <TextInput value={reopenWhy} onChange={(e) => setReopenWhy(e.target.value)} />
                </label>
                <BarButton disabled={busy || reopenWhy.trim().length < 3} onClick={() => void reopen()}>
                  {t("ss.reopenBtn")}
                </BarButton>
              </div>
            ) : null}
            <BarButton tone="ghost" onClick={() => setFixed(null)}>
              {t("common.close")}
            </BarButton>
          </section>
        ) : null}

        {addr ? <AddressPickCard reply={addr} busy={busy} onPick={(pickInput) => void submit(addr.woNo, false, pickInput)} onCancel={() => setAddr(null)} /> : null}

        {place ? (
          <section className="rounded-xl border border-action bg-action-tint p-3" role="alertdialog" aria-label={t("ss.otherPlace")}>
            <p className="font-semibold">{t("ss.otherPlaceOf", { name: server(palletName(place.woNo)) })}</p>
            <p className="mt-1 text-sm">
              {t("ss.draftPlace", { place: server(place.draftPlace) })}
              <br />
              {t("ss.thisPlace", { place: server(place.thisPlace) })}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <BarButton tone="ghost" onClick={() => setPlace(null)}>
                {t("ss.dontMix")}
              </BarButton>
              <BarButton onClick={() => void submit(place.woNo, true)}>{t("ss.addSame")}</BarButton>
            </div>
          </section>
        ) : null}

        {tab === "sign" ? null : loaded && shown.length ? (
          shown.map((draft) => (
            <DraftCard
              key={draft.id}
              draft={draft}
              busy={busy}
              asking={askCancel === draft.id}
              onAsk={setAskCancel}
              onCancel={cancel}
              onConfirm={confirm}
              onRemove={remove}
              onRemoveBox={(id) => void removeBox(id)}
              supplier={supplier}
              onSend={(id, back) => void send(id, back)}
              linkFrom={linkFrom}
              onLink={(woNo) => (linkFrom && linkFrom !== woNo ? void linkPallets(linkFrom, woNo) : setLinkFrom(linkFrom === woNo ? "" : woNo))}
              onUnlink={(woNo) => void unlinkPallet(woNo)}
            />
          ))
        ) : loaded && !done ? (
          <p className="text-center text-sm text-muted">{t(tab === "cartons" ? "ss.cartonsFirst" : "ss.first")}</p>
        ) : null}
        {supplier ? <SupplierNotes notes={notes} /> : null}
      </div>

      {need ? (
        <div className="fixed inset-0 z-40 grid place-items-end bg-header/50 p-3 sm:place-items-center" role="dialog" aria-label={t("ss.needAria")}>
          <form
            className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const weights: Record<string, number> = {};
              for (const w of need.weights) weights[w.itemCode] = Number(String(form.get(`kg-${w.itemCode}`) ?? "").replace(",", "."));
              void confirm(need.scanId, weights, String(form.get("hs") ?? ""));
            }}
          >
            <p className="font-bold">{t("ss.needTitle")}</p>
            {need.weights.map((w) => (
              <label key={w.itemCode} className="grid gap-1 text-sm">
                <span className="font-semibold">
                  {t("ss.cartonKg")} — <bdi>{server(w.itemCode)}</bdi> {server(w.description)}
                </span>
                <TextInput name={`kg-${w.itemCode}`} inputMode="decimal" required aria-label={t("ss.cartonKgOf", { code: w.itemCode })} />
              </label>
            ))}
            {need.hsCode ? (
              <label className="grid gap-1 text-sm">
                <span className="font-semibold">{t("ss.hsCode")}</span>
                <TextInput name="hs" dir="ltr" required aria-label="HS CODE" />
              </label>
            ) : null}
            <p className="text-xs text-muted">{t("ss.savedNext")}</p>
            <div className="grid grid-cols-2 gap-2">
              <BarButton type="submit" disabled={busy}>
                {t("ss.issue")}
              </BarButton>
              <BarButton tone="ghost" onClick={() => setNeed(null)}>
                {t("common.cancel")}
              </BarButton>
            </div>
          </form>
        </div>
      ) : null}

    </Shell>
  );
}

/** טיוטה אחת, של הזמנה אחת: מה שנסרק בה, ומה שמפיק או מבטל אותה בלבד */
/** התעודות של הספק: מה קרה לכל אחת אחרי השליחה, וחתימה על מה שיצא */
function SupplierNotes({ notes }: { notes: SupplierNote[] }) {
  const { t, server } = useT();
  const tone: Record<SupplierNote["state"], string> = {
    printed: "bg-run text-run-ink",
    signed: "bg-paper text-muted",
    waiting: "bg-action-tint",
    issued: "bg-action-tint",
    failed: "bg-hold text-hold-ink",
    cancelled: "bg-hold text-hold-ink",
  };
  return (
    <section className="rounded-xl border border-line bg-card p-3" aria-label={t("ss.myNotes")}>
      <h2 className="mb-2 font-bold">{t("ss.myNotes")}</h2>
      {notes.length ? (
        <ul className="grid grid-cols-1 gap-2">
          {notes.map((n) => (
            <li key={n.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-bold">
                  <bdi dir="ltr">{n.docNo}</bdi> · {n.customer}
                </p>
                <p className={`mt-1 inline-block rounded-md px-2 py-0.5 text-sm font-semibold ${tone[n.state]}`}>
                  {n.state === "signed" ? t("ss.state.signed", { who: server(n.signedBy) }) : t(`ss.state.${n.state}`)}
                </p>
              </div>
              {n.state === "printed" || n.state === "waiting" || n.state === "issued" || n.state === "failed" ? (
                <Link to="/supplier-sign/$id" params={{ id: n.id }} className="shrink-0 rounded-lg border border-line px-3 py-2 text-sm font-semibold">
                  {t("ss.signNote")}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("ss.noNotes")}</p>
      )}
    </section>
  );
}

function DraftCard({
  draft,
  busy,
  asking,
  onAsk,
  onCancel,
  onConfirm,
  onRemove,
  onRemoveBox,
  supplier = false,
  onSend,
  linkFrom = "",
  onLink,
  onUnlink,
}: {
  /** "על אותו משטח" on the rows (the owner 13.12): the first tap picks a sign, a tap on another one links the two */
  linkFrom?: string;
  onLink?: (woNo: string) => void;
  onUnlink?: (woNo: string) => void;
  draft: ScanDraft;
  busy: boolean;
  asking: boolean;
  onAsk: (scanId: string) => void;
  onCancel: (scanId: string) => void;
  onConfirm: (scanId: string) => void;
  onRemove: (woId: string) => void;
  onRemoveBox?: (boxId: string) => void;
  supplier?: boolean;
  onSend?: (scanId: string, back: boolean) => void;
}) {
  const { t, server } = useT();
  // טיוטת קרטונים (בעלים 16.11): סופרים קרטונים, ולא משטחים
  const cartons = draft.mode === "cartons";
  const count = cartons ? draft.boxes.length : draft.pallets.length;
  const sent = Boolean(draft.sentAt);
  const lineOf = (woId: string) => draft.lines.find((l) => l.woIds.includes(woId));
  const signs = draft.pallets.filter((p) => !p.loose).length;
  const canLink = !sent && !cartons && !supplier && Boolean(onLink) && signs > 1;
  return (
    <section className="rounded-xl border border-line bg-card p-3" aria-label={draft.orderNo && !cartons ? t("ss.draftOf", { order: draft.orderNo }) : t("ss.draft")}>
      <p className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-lg font-bold">{draft.customer}</span>
        {draft.docNo ? (
          <span className="shrink-0 text-sm text-muted">
            {t("ss.draftNo")} <bdi dir="ltr">{docLabel(draft.docNo)}</bdi>
          </span>
        ) : null}
      </p>
      {draft.orderNo && !cartons ? (
        <p className="text-sm font-semibold">
          {t("ss.orderNo")} <bdi>{draft.orderNo}</bdi>
        </p>
      ) : null}
      <p className="text-sm text-muted">
        {server(draft.placeLabel)}
        {draft.lang === "en" ? ` · ${t("ss.packingEn")}` : ""}
      </p>
      {/* two signs on one pallet: the note counts the physical pallets (the owner 13.12, "לא מציגה גם כמו שצריך") */}
      {!cartons && draft.totals.pallets < signs ? (
        <p className="text-sm font-bold text-[#93650C]" data-testid="physical-count">
          {draft.totals.pallets === 1 ? t("ss.physicalOne", { signs: heNum(signs) }) : t("ss.physicalCount", { signs: heNum(signs), n: heNum(draft.totals.pallets) })}
        </p>
      ) : null}
      <ul className="mt-3 grid grid-cols-1 gap-2 text-sm" aria-label={t("ss.lines")}>
        {draft.lines.map((l) => (
          <li key={l.key} className="flex items-baseline justify-between gap-2 rounded-lg bg-paper px-3 py-2">
            <bdi className="min-w-0 truncate font-semibold">{server(l.itemCode)}</bdi>
            <span className="shrink-0 text-end tabular-nums">
              {l.split
                ? l.split.split("\n").map((row) => (
                    <span key={row} className="block font-bold">
                      <bdi dir="ltr">{row}</bdi>
                    </span>
                  ))
                : null}
              <span className="block text-xs text-muted">
                {heNum(l.qty)} {t("unit.units")} ·{" "}
                {l.cartons ? `${t("ss.cartonsN", { n: heNum(l.cartons) })}${l.pallets || l.sharedNo ? " · " : ""}` : ""}
                {l.sharedNo ? t("ss.sharedBadge", { n: l.sharedNo }) : l.pallets ? `${heNum(l.pallets)} ${t("ss.pallets")}` : ""}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {/* LOGIX-PARTIAL (הבעלים 30.11): העמסה חלקית — מה נשאר פתוח בפקע אחרי התעודה הזו, כדי שלא ייראה כאילו הכל יצא */}
      {draft.rest?.some((r) => r.partial) ? (
        <ul className="mt-2 grid grid-cols-1 gap-1 text-sm" aria-label={t("ss.restAria")}>
          {draft.rest
            .filter((r) => r.partial)
            .map((r) => (
              <li key={r.orderId} className="rounded-lg border border-setup bg-setup/40 px-3 py-2">
                <span className="font-semibold">{t("ss.partialJob", { job: r.jobNo })}</span>{" "}
                {r.open ? t("ss.restOpen", { n: heNum(r.open) }) : ""}
                {r.open && r.waitingPallets ? " · " : ""}
                {r.waitingPallets ? t("ss.restWaiting", { n: heNum(r.waitingPallets), qty: heNum(r.waitingQty) }) : ""}
              </li>
            ))}
        </ul>
      ) : null}
      {cartons ? (
        <ul className="mt-3 grid grid-cols-1 gap-2" aria-label={t("ss.tabCartons")}>
          {draft.boxes.map((b) => (
            <li key={b.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-bold">{t("ss.boxRow", { n: b.boxNo, of: b.boxCount, qty: heNum(b.qty) })}</p>
                <p className="truncate text-sm text-muted">{server(palletName(b.woNo))}</p>
                <CustomerOrder orderNo={draft.pallets.find((p) => p.woId === b.woId)?.orderNo} className="block truncate text-sm font-semibold" />
              </div>
              {sent ? null : (
                <button type="button" onClick={() => onRemoveBox?.(b.id)} aria-label={t("ss.removeBox", { n: b.boxNo, of: b.boxCount })} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-paper">
                  <X className="size-5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <ul className={`mt-3 grid grid-cols-1 gap-2 ${cartons ? "hidden" : ""}`}>
        {draft.pallets.map((p) => {
          const shared = lineOf(p.woId)?.sharedNo ?? "";
          return (
          <li key={p.woId} className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${linkFrom === p.woNo ? "border-[#D99A1E] bg-[#FDF4E2]" : "border-line"}`} data-shared={shared || undefined}>
            <div className="min-w-0 flex-1">
              <p className="font-bold">{server(palletName(p.woNo))}</p>
              {shared ? (
                <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-[#FDF4E2] px-2 py-0.5 text-xs font-bold text-[#93650C]" data-testid="shared-badge">
                  <Layers className="size-3.5" aria-hidden />
                  {t("ss.sharedBadge", { n: shared })}
                  {!sent && onUnlink ? (
                    <button type="button" className="ms-1 underline" onClick={() => onUnlink(p.woNo)} aria-label={t("ss.samePalletUndo")}>
                      <X className="size-3.5" aria-hidden />
                    </button>
                  ) : null}
                </span>
              ) : null}
              <CustomerOrder orderNo={p.orderNo} className="block truncate text-sm font-semibold" />
              <p className="truncate text-sm text-muted">
                <bdi>{server(p.itemCode)}</bdi> · {server(p.description)}
              </p>
              {/* "על אותו משטח": a sign not on a shared pallet yet, or any other sign once one is picked */}
              {canLink && !p.loose && (!shared || (linkFrom && linkFrom !== p.woNo)) ? (
                <button type="button" disabled={busy} onClick={() => onLink!(p.woNo)} className={`mt-1 rounded-lg border px-2 py-1 text-xs font-semibold ${linkFrom === p.woNo ? "border-[#D99A1E] text-[#93650C]" : "border-line text-title"}`} aria-pressed={linkFrom === p.woNo}>
                  {linkFrom === p.woNo ? t("ss.linkPick") : t("ss.linkRow")}
                </button>
              ) : null}
            </div>
            <span className="text-end text-sm tabular-nums">
              {heNum(p.qty)} {t("unit.units")}
              {p.cartons ? <span className="block text-xs text-muted">{t("ss.cartonsN", { n: heNum(p.cartons) })}</span> : null}
              {p.split ? (
                <span className="block text-xs text-muted">
                  <bdi dir="ltr">{p.split}</bdi>
                </span>
              ) : null}
            </span>
            {sent ? null : (
              <button type="button" onClick={() => onRemove(p.woId)} aria-label={t("ss.remove", { name: server(palletName(p.woNo)) })} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-paper">
                <X className="size-5" />
              </button>
            )}
          </li>
          );
        })}
      </ul>
      {sent ? (
        <div className="mt-3 grid gap-2 rounded-lg bg-action-tint p-3" role="status">
          <p className="font-bold">{t("ss.sent")}</p>
          <p className="text-sm">{t("ss.sentHint")}</p>
          <BarButton tone="ghost" disabled={busy} onClick={() => onSend?.(draft.id, true)}>
            {t("ss.reopen")}
          </BarButton>
        </div>
      ) : asking ? (
        <div className="mt-3 grid gap-2" role="alertdialog" aria-label={t("ss.cancelAria")}>
          <p className="text-center font-semibold">{t(cartons ? "ss.cartonsCancelAsk" : "ss.cancelAsk", { n: heNum(count) })}</p>
          <div className="grid grid-cols-2 gap-2">
            <BarButton tone="deep" onClick={() => onCancel(draft.id)}>
              {t("ss.cancelYes")}
            </BarButton>
            <BarButton tone="ghost" onClick={() => onAsk("")}>
              {t("ss.cancelNo")}
            </BarButton>
          </div>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
          <BarButton onClick={() => (supplier ? onSend?.(draft.id, false) : onConfirm(draft.id))} disabled={busy}>
            {busy ? t("login.busy") : supplier ? t("ss.send", { n: heNum(count) }) : cartons ? t("ss.confirmCartons", { n: heNum(count) }) : draft.totals.pallets === 1 ? t("ss.confirmOne") : t("ss.confirm", { n: heNum(Math.max(draft.totals.pallets, 1)) })}
          </BarButton>
          <BarButton tone="ghost" onClick={() => onAsk(draft.id)}>
            <Trash2 className="size-5" aria-hidden /> {t("ss.cancelDraft")}
          </BarButton>
        </div>
      )}
    </section>
  );
}

/** לקוח עם "נדרשת בחירת כתובת" (הבעלים 30.11): כתובת מוכרת בנגיעה, או כתובת חדשה (עיר חובה) שנכנסת לרשימה. אותו מסך בטלפון של הנהג */
function AddressPickCard({ reply, busy, onPick, onCancel }: { reply: Extract<ScanReply, { kind: "addressPick" }>; busy: boolean; onPick: (pick: Record<string, string>) => void; onCancel: () => void }) {
  const { t } = useT();
  const [fresh, setFresh] = useState(false);
  const [f, setF] = useState({ street: "", city: "", contact: "", phone: "", note: "" });
  const field = "h-12 min-w-0 rounded-lg border border-line bg-card px-2";
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((cur) => ({ ...cur, [k]: e.target.value }));
  return (
    <section className="grid gap-2 rounded-xl border border-action bg-action-tint p-3" role="alertdialog" aria-label={t("sc.pickTitle", { customer: reply.customer })}>
      <p className="font-semibold">{t("sc.pickTitle", { customer: reply.customer })}</p>
      {reply.places.map((p) => (
        <button key={p.id} type="button" disabled={busy} className="min-h-12 rounded-lg border border-line bg-card px-3 text-start break-words disabled:opacity-50" onClick={() => onPick({ locationId: p.id })}>
          <b>{p.label || p.address}</b>
          {p.label ? <span className="text-muted"> · {p.address}</span> : null}
        </button>
      ))}
      {!fresh ? (
        <BarButton tone="ghost" onClick={() => setFresh(true)}>
          {t("sc.pickNew")}
        </BarButton>
      ) : (
        <div className="grid gap-2">
          <input className={field} value={f.street} onChange={set("street")} placeholder={t("sc.street")} aria-label={t("sc.street")} />
          <input className={field} value={f.city} onChange={set("city")} placeholder={t("sc.city")} aria-label={t("sc.city")} aria-required="true" />
          <input className={field} value={f.contact} onChange={set("contact")} placeholder={t("sc.contact")} aria-label={t("sc.contact")} />
          <input className={field} value={f.phone} onChange={set("phone")} inputMode="tel" dir="ltr" placeholder={t("sc.phone")} aria-label={t("sc.phone")} />
          <input className={field} value={f.note} onChange={set("note")} placeholder={t("sc.note")} aria-label={t("sc.note")} />
          <BarButton disabled={busy || !f.street.trim() || !f.city.trim()} onClick={() => onPick(f)}>
            {t("sc.save")}
          </BarButton>
        </div>
      )}
      <BarButton tone="ghost" onClick={onCancel}>
        {t("common.close")}
      </BarButton>
    </section>
  );
}

/**
 * The existing claim of a refused pallet (approved design "הזמנה אחת, שני יעדים"): who holds it and since when, and a button to open it.
 * The office (/ship) opens the note or draft itself; a warehouse worker sees the claim in place (its pallets, holder, time). Nothing changes.
 */
function ClaimBox({ claim, open, onOpen, canOffice }: { claim: PalletClaim; open: boolean; onOpen: (v: boolean) => void; canOffice: boolean }) {
  const { t, server } = useT();
  const m = claimMessage(claim);
  const who = server(m.vars.who);
  const label = claim.kind === "workerDraft" ? t("claim.openDraft", { who }) : t("claim.openNote");
  return (
    <div data-claim={claim.kind} className="flex flex-col gap-2 rounded-xl border border-[#F3C4BF] bg-card p-3">
      {canOffice && claim.deliveryId ? (
        <Link to="/ship/$id" params={{ id: claim.deliveryId }} className="rounded-xl border border-line px-3 py-2 text-center font-bold">
          {label}
        </Link>
      ) : (
        <button type="button" aria-expanded={open} className="rounded-xl border border-line px-3 py-2 font-bold" onClick={() => onOpen(!open)}>
          {open ? t("claim.close") : label}
        </button>
      )}
      {open ? (
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-semibold">{[claim.docNo, who ? t("claim.by", { who }) : "", m.vars.at].filter(Boolean).join(" · ")}</span>
          {claim.pallets.length ? <span dir="auto">{t("claim.inDraft", { list: claim.pallets.map((w) => server(palletName(w))).join(", ") })}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * "שלט נוסף על אותו משטח" (the owner 14.12: "לחיצה על הכפתור תאפשר שתי אופציות או פתיחת מצלמה לבחירת המשטח הבא, או בחירת שלט שכבר נסרק
 * מהרשימה"): tick any number of tags already in one draft and put them on one pallet, or pick one and scan the next tag.
 */
function SameSheet({ drafts, picked, busy, onPick, onJoin, onScanNext, onCancel }: { drafts: ScanDraft[]; picked: string[]; busy: boolean; onPick: (list: string[]) => void; onJoin: (list: string[]) => void; onScanNext: (from: string) => void; onCancel: () => void }) {
  const { t, server } = useT();
  const list = drafts.filter((d) => d.mode !== "cartons" && !d.sentAt);
  const draftOf = (woNo: string) => list.find((d) => d.pallets.some((p) => p.woNo === woNo));
  const toggle = (woNo: string) => {
    if (picked.includes(woNo)) return onPick(picked.filter((x) => x !== woNo));
    // one draft only: a tag of another draft (another customer or order) starts a new choice
    const same = picked.filter((x) => draftOf(x)?.id === draftOf(woNo)?.id);
    onPick([...same, woNo]);
  };
  return (
    <section className="grid gap-2 rounded-xl border-2 border-[#D99A1E] bg-card p-3" role="dialog" aria-label={t("ss.samePallet")} data-testid="same-sheet">
      <p className="font-bold">{t("ss.sameSheetTitle")}</p>
      <p className="text-sm text-muted">{t("ss.sameSheetHint")}</p>
      {list.map((d) => (
        <div key={d.id} className="grid gap-1">
          {list.length > 1 ? <p className="text-sm font-semibold">{d.customer}{d.orderNo ? ` · ${d.orderNo}` : ""}</p> : null}
          {d.pallets
            .filter((p) => !p.loose)
            .map((p) => {
              const shared = d.lines.find((l) => l.woIds.includes(p.woId))?.sharedNo ?? "";
              return (
                <label key={p.woId} className="flex min-h-11 items-center gap-3 rounded-lg border border-line px-3">
                  <input type="checkbox" className="size-5" checked={picked.includes(p.woNo)} onChange={() => toggle(p.woNo)} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold">{server(palletName(p.woNo))}</span>
                    <span className="block truncate text-xs text-muted">
                      <bdi>{server(p.itemCode)}</bdi> · {heNum(p.qty)} {t("unit.units")}
                      {shared ? ` · ${t("ss.sharedBadge", { n: shared })}` : ""}
                    </span>
                  </span>
                </label>
              );
            })}
        </div>
      ))}
      <div className="grid gap-2">
        <BarButton disabled={busy || picked.length < 2} onClick={() => onJoin(picked)}>
          {t("ss.sameJoin", { n: heNum(Math.max(picked.length, 2)) })}
        </BarButton>
        <BarButton tone="ghost" disabled={busy || picked.length !== 1} onClick={() => onScanNext(picked[0]!)}>
          {t("ss.sameScanNext")}
        </BarButton>
        <button type="button" className="text-sm font-semibold text-muted underline" onClick={onCancel}>
          {t("ss.samePalletCancel")}
        </button>
      </div>
    </section>
  );
}
