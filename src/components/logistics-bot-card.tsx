/**
 * בוט לוגיסטיקה בניהול → משאית (בעלים 17.11): מפתח (נוצר כאן, מוצג פעם אחת, אף פעם לא בצ'אט), מתי פנה לאחרונה, מה מותר לו,
 * והדוחות שלו — דוח יומי ו"חוות דעת לשיפור". כל מה שהבוט עושה מופיע גם ב"סידור משלוחים" → יומן פעולות.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createLogisticsBotKey, logisticsBotView, refreshLogisticsBotGroups, revokeLogisticsBotKey, setLogisticsBotGroup, setLogisticsBotGroupSend, setLogisticsBotHashScope, setLogisticsBotLogixScopes, type LogisticsBotView } from "@/lib/mes/api";
import { useProfile } from "@/components/mes-ui";
import { hasModule } from "@/modules/registry";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT, type MessageKey } from "@/lib/i18n";

/** כל ההרשאות דרך הספר (he+en) */
const SCOPE_KEY: Record<string, MessageKey> = {
  read: "lx.bot.scopeRead",
  feedback: "lx.bot.scopeFeedback",
  plan: "lx.bot.scopePlan",
  load: "lx.bot.scopeLoad",
  cards: "lx.bot.scopeCards",
  notes: "lx.bot.scopeNotes",
  complaints: "lx.bot.scopeComplaints",
  propose: "lx.bot.scopePropose",
  exceptions: "lx.bot.scopeExceptions",
  "hash:write": "lx.bot.scopeHashWrite",
  "group:send": "lx.bot.scopeGroupSend",
};

export function LogisticsBotCard() {
  const { t: say } = useT();
  const [view, setView] = useState<LogisticsBotView | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const profile = useProfile();
  const logix = hasModule(profile, "logix_ops");
  const owner = profile.roles?.includes("owner") ?? false;
  const [group, setGroup] = useState("");
  const [groupSaved, setGroupSaved] = useState(false);
  const load = useCallback(async () => {
    const r = await logisticsBotView();
    if (r.ok) {
      setView(r.data);
      setGroup(r.data.groupChat);
    } else setError(r.error);
  }, []);
  const saveGroup = async (chat: string) => {
    setError("");
    setGroupSaved(false);
    const r = await setLogisticsBotGroup({ data: { chat } });
    if (!r.ok) return setError(r.error);
    setGroupSaved(true);
    await load();
  };
  useEffect(() => {
    void load();
  }, [load]);
  const refreshGroups = useCallback(async () => {
    setError("");
    const r = await refreshLogisticsBotGroups();
    if (!r.ok) return setError(r.error);
    await load();
  }, [load]);
  // the server's group list: asked once by itself when there is none yet, and the card looks again every 10 seconds while it waits
  const asked = useRef(false);
  useEffect(() => {
    if (!view?.connected) return;
    if (!asked.current && !view.groupList.groups.length && !view.groupList.waiting) {
      asked.current = true;
      void refreshGroups();
      return;
    }
    if (!view.groupList.waiting) return;
    const id = setTimeout(() => void load(), 10_000);
    return () => clearTimeout(id);
  }, [view, load, refreshGroups]);
  if (!view) return error ? <p className="font-semibold text-late-ink">{error}</p> : null;
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label="בוט לוגיסטיקה">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-bold">בוט לוגיסטיקה</h3>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded-full px-3 py-1 font-bold ${view.connected ? "bg-ok text-ok-ink" : "bg-soft text-muted"}`}>{view.connected ? "מחובר" : "לא מחובר"}</span>
          {view.connected ? <span className="text-muted">{view.seenAt ? `פנה לאחרונה ${fmtDateTime(view.seenAt)}` : "עוד לא פנה"}</span> : null}
        </span>
      </div>
      <p className="text-sm text-muted">
        הבוט הוא עוד משתמש של סידור המשלוחים: רואה את מה שרואים במסך, ובהמשך עושה את מה שמותר לו — וכל פעולה שלו נרשמת ביומן הפעולות. אסור לו: מחירים, הנפקה וביטול
        תעודות, חתימות, סימון "נמסרה" בלי חתימה, משתמשים ומחיקה.
      </p>
      {view.connected ? <p className="text-sm">{say("lx.bot.allowed")} {view.scopes.map((s) => (SCOPE_KEY[s] ? say(SCOPE_KEY[s]!) : s)).join(" · ")}</p> : null}
      {view.connected && logix ? (
        <label className="inline-flex w-fit items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={view.scopes.includes("propose") && view.scopes.includes("exceptions")}
            onChange={async (e) => {
              setError("");
              const r = await setLogisticsBotLogixScopes({ data: { on: e.target.checked } });
              if (!r.ok) return setError(r.error);
              await load();
            }}
          />
          {say("lx.bot.logixScopes")}
        </label>
      ) : null}
      {view.connected && owner ? (
        <label className="inline-flex w-fit items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={view.scopes.includes("hash:write")}
            onChange={async (e) => {
              setError("");
              const r = await setLogisticsBotHashScope({ data: { on: e.target.checked } });
              if (!r.ok) return setError(r.error);
              await load();
            }}
          />
          חשבשבת: הבוט רשאי לבקש שליחה חוזרת של תעודה אחת (הסוכן בודק שאין כבר מסמך כזה בחשבשבת)
        </label>
      ) : null}
      {view.connected ? (
        <div className="grid gap-2 rounded-lg border border-line p-3 text-sm" aria-label={say("lx.bot.groupTitle")}>
          <b>{say("lx.bot.groupTitle")}</b>
          <p className="text-muted">{say("lx.bot.groupHint")}</p>
          {view.groupList.groups.length ? (
            <label className="grid gap-1">
              <span className="font-semibold">{say("lx.bot.groupPick")}</span>
              <select
                className="h-11 rounded-lg border border-line bg-card px-3"
                value={view.groupList.groups.some((g) => g.id === view.groupChat) ? view.groupChat : ""}
                onChange={(e) => {
                  setGroup(e.target.value);
                  if (e.target.value) void saveGroup(e.target.value);
                }}
              >
                <option value="">{say("lx.bot.groupPickNone")}</option>
                {view.groupList.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name || g.id}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="h-11 rounded-lg border border-line px-4 font-semibold" disabled={view.groupList.waiting} onClick={() => void refreshGroups()}>
              {say("lx.bot.groupRefresh")}
            </button>
            <span className="text-muted">
              {view.groupList.waiting
                ? say("lx.bot.groupListWaiting")
                : view.groupList.failed
                  ? say("lx.bot.groupListFailed")
                  : view.groupList.listedAt
                    ? say("lx.bot.groupListAt", { at: fmtDateTime(view.groupList.listedAt) })
                    : ""}
            </span>
          </div>
          <label className="grid gap-1">
            <span className="font-semibold">{say("lx.bot.groupId")}</span>
            <input dir="ltr" className="h-11 rounded-lg border border-line bg-card px-3" value={group} placeholder="120363900000000003@g.us" onChange={(e) => setGroup(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="h-11 rounded-lg bg-[#15324A] px-4 font-semibold text-white" onClick={() => void saveGroup(group)}>
              {say("lx.bot.groupSave")}
            </button>
            {view.groupChat ? (
              <button type="button" className="h-11 rounded-lg border border-line px-4 font-semibold" onClick={() => void saveGroup("")}>
                {say("lx.bot.groupOff")}
              </button>
            ) : null}
            {groupSaved ? <span className="font-semibold text-ok-ink">{say("lx.bot.groupSaved")}</span> : null}
          </div>
          {view.groupChat ? <p className="text-muted">{view.groupReadAt ? say("lx.bot.groupRead", { at: fmtDateTime(view.groupReadAt) }) : say("lx.bot.groupNotRead")}</p> : null}
          {view.groupChat && owner ? (
            <label className="inline-flex w-fit items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={view.scopes.includes("group:send")}
                onChange={async (e) => {
                  setError("");
                  const r = await setLogisticsBotGroupSend({ data: { on: e.target.checked } });
                  if (!r.ok) return setError(r.error);
                  await load();
                }}
              />
              {say("lx.bot.groupSend")}
            </label>
          ) : null}
        </div>
      ) : null}
      {key ? (
        <div className="grid gap-2 rounded-lg border-2 border-[#D9AD4B] bg-[#FBF5E6] p-3 text-sm">
          <b>המפתח מוצג רק עכשיו. מעתיקים אותו להגדרות של הבוט, ולא שולחים אותו בשום צ'אט.</b>
          <code dir="ltr" className="break-all rounded bg-card p-2 text-xs">{key}</code>
          <button type="button" className="h-11 rounded-lg border border-line bg-card px-3 font-semibold" onClick={() => void navigator.clipboard?.writeText(key)}>העתקה</button>
        </div>
      ) : null}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="h-11 rounded-lg bg-[#15324A] px-4 font-semibold text-white"
          onClick={async () => {
            setError("");
            const r = await createLogisticsBotKey();
            if (!r.ok) return setError(r.error);
            setKey(r.data.key);
            await load();
          }}
        >
          {view.connected ? "מפתח חדש (הישן מפסיק לעבוד)" : "יצירת מפתח לבוט"}
        </button>
        {view.connected ? (
          <button
            type="button"
            className="h-11 rounded-lg border border-line px-4 font-semibold text-late-ink"
            onClick={async () => {
              const r = await revokeLogisticsBotKey();
              if (!r.ok) return setError(r.error);
              setKey("");
              await load();
            }}
          >
            ניתוק הבוט
          </button>
        ) : null}
      </div>
      {view.feedback.length ? (
        <details className="rounded-lg border border-line p-3 text-sm">
          <summary className="cursor-pointer font-semibold">דוחות וחוות דעת מהבוט ({view.feedback.length})</summary>
          <ul className="mt-2 grid gap-2">
            {view.feedback.map((f) => (
              <li key={f.id} className="rounded-lg bg-soft p-2">
                <p className="text-xs text-muted">{fmtDateTime(f.createdAt)} · {f.kind === "daily" ? "דוח יומי" : "חוות דעת לשיפור"}{f.readAt ? ` · נקרא${f.verdict ? `: ${f.verdict}` : ""}` : ""}</p>
                <p className="whitespace-pre-wrap">{f.text}</p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
