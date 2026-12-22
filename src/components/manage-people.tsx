/**
 * ניהול → עובדים ומנהלים.
 *
 * • הוספת משתמש: בוחרים תפקיד — עובד (רואה רק מכונות ששויכו לו) או מנהל (רואה ומנהל הכל).
 *   רק מנהל רואה את המסך הזה, והשרת בודק את זה בכל פעולה.
 * • לכל משתמש: מכונות (לעובד), שינוי שם, איפוס סיסמה, ושינוי תפקיד עם אישור.
 *   מנהל עם וי "מקבל בקשות שחזור" מקבל במייל קישור חד־פעמי כשמישהו לוחץ "שכחתי סיסמה" במסך הכניסה.
 *   הסיסמה שלך: עם הסיסמה הנוכחית. סיסמה קיימת לא מוצגת לאף אחד — היא נשמרת מוצפנת חד־כיוונית.
 *   השרת שומר שתמיד יישאר מנהל אחד לפחות, ומנהל לא מוריד את עצמו.
 * • חתימה (מנהל): תמונת חתימה אחת בכרטיס — נכנסת ל־C.O.C שהוא מנפיק. חותמת המפעל — הבעלים, פעם אחת (docs/coc.md).
 */
import { Check, Eye, EyeOff, KeyRound, PenLine, Pencil, Search, ShieldCheck, UserPlus, Wrench, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { BarButton, Note, TextInput, useProfile } from "@/components/mes-ui";
import { setMemberGrant } from "@/modules/api";
import { MemberGrants } from "@/modules/ui/member-grants";
import { hasModule } from "@/modules/registry";
import { createOperator, listPeople, setAgentPhone, removeMember, renameMember, resetPassword, setGrants, setMailApprover, setMemberRole, setMemberRoles, setMemberSignature, setMemberAgent, setMemberPartner, setRecoveryReceiver, type HashAgentRef, type Person } from "@/lib/mes/api";
import { MANAGER_ROLES, ROLE_HINT, ROLE_LABEL, type ManagerRole } from "@/lib/mes/rules/roles";
import { cleanSignature, SIGNATURE_COMPANY } from "@/lib/mes/rules/signature-clean";
import { centerName, CENTERS, STAGE_PICK, type MachineRef } from "@/lib/mes/catalog";
import { authClient } from "@/lib/auth/client";
import { useT } from "@/lib/i18n";
import { MIN_PASSWORD } from "@/lib/mes/rules/worker-login";

// שקע של מודול הנוכחות (הבעלים 8.12.2026): מספר העובד בעדכנית ואיפה הוא מחתים — רק כשהמודול דולק, lazy
const MemberAttendanceFields = lazy(() => import("@/modules/attendance/ui/manager").then((m) => ({ default: m.MemberAttendanceFields })));
// "ייבוא מספרים מעדכנית": הקובץ נקרא בדפדפן, ורק שם, מספר עובד, כרטיס, סטטוס ומחלקה נשלחים
const AdkanitImport = lazy(() => import("@/modules/attendance/ui/manager").then((m) => ({ default: m.AdkanitImport })));

type Role = "operator" | "manager";

const ROLE: Record<Role, { label: string; hint: string }> = {
  operator: { label: "עובד", hint: "רואה ומדווח רק על המכונות שמשייכים לו" },
  manager: { label: "מנהל", hint: "לפי התפקידים שהבעלים נותן: מכירות, הדפסה, ייצור, אדמיניסטרטיבי או בעלים" },
};

/** סיסמה קריאה: בלי תווים שמתבלבלים (0/O, 1/l) */
function makePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint32Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

/** תמונת חתימה: הרקע נעשה שקוף והיא נחתכת לגבולות הקו (rules/signature-clean.ts). null: אין בתמונה חתימה */
async function signatureImage(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 600 / img.naturalWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const clean = cleanSignature({ data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height });
    if (!clean) return null;
    canvas.width = clean.width;
    canvas.height = clean.height;
    const out = ctx.createImageData(clean.width, clean.height);
    out.data.set(clean.data);
    ctx.putImageData(out, 0, 0);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "");
}

export function PeopleManager() {
  const me = useProfile();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [machines, setMachines] = useState<MachineRef[]>([]);
  const [hashAgents, setHashAgents] = useState<HashAgentRef[]>([]);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState("");

  async function load() {
    const res = await listPeople();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPeople(res.data.people);
    setMachines(res.data.machines);
    setHashAgents(res.data.hashAgents);
    setSuppliers(res.data.suppliers);
  }

  useEffect(() => {
    void load();
  }, []);

  function done(text: string) {
    setError("");
    setInfo(text);
    void load();
  }

  const q = filter.trim().toLowerCase();
  const visible = (people ?? []).filter((p) => !q || p.displayName.toLowerCase().includes(q) || p.email.toLowerCase().includes(q) || p.username.includes(q));
  const managers = visible.filter((p) => p.role === "manager");
  const operators = visible.filter((p) => p.role === "operator");
  const managerCount = (people ?? []).filter((p) => p.role === "manager").length;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold">עובדים ומנהלים</h2>
          <p className="text-sm text-muted">
            {people ? `${managerCount} מנהלים · ${people.length - managerCount} עובדים` : "טוען…"}
          </p>
        </div>
        <label className="flex h-11 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action">
          <Search className="size-4 text-muted" aria-hidden />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="חיפוש שם, אימייל או שם משתמש" aria-label="חיפוש שם, אימייל או שם משתמש" className="w-44 bg-transparent text-sm outline-none" />
        </label>
        <BarButton onClick={() => setAdding((v) => !v)}>
          <UserPlus className="size-4" />
          הוספת משתמש
        </BarButton>
      </div>

      {adding ? (
        <NewPersonForm
          machines={machines}
          onCancel={() => setAdding(false)}
          onError={setError}
          onCreated={(text) => {
            setAdding(false);
            done(text);
          }}
        />
      ) : null}

      {error ? (
        <p className="rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      ) : (
        <Note text={info} />
      )}

      {!people && !error ? <div className="h-32 animate-pulse rounded-xl bg-wait" /> : null}

      {people && hasModule(me, "attendance") ? (
        <Suspense fallback={null}>
          <AdkanitImport members={people.filter((p) => !p.partnerId).map((p) => ({ userId: p.userId, name: p.displayName }))} />
        </Suspense>
      ) : null}

      {people ? (
        <>
          <Group title="מנהלים" icon={<ShieldCheck className="size-4" />} empty="אין מנהלים שעונים לחיפוש">
            {managers.map((person) => (
              <PersonCard key={person.userId} person={person} self={person.userId === me.userId} lastManager={managerCount <= 1} machines={machines} hashAgents={hashAgents} suppliers={suppliers} onDone={done} onError={setError} />
            ))}
          </Group>
          <Group title="עובדים" icon={<Wrench className="size-4" />} empty={q ? "אין עובדים שעונים לחיפוש" : "עדיין אין עובדים. 'הוספת משתמש' למעלה."}>
            {operators.map((person) => (
              <PersonCard key={person.userId} person={person} self={false} lastManager={false} machines={machines} hashAgents={hashAgents} suppliers={suppliers} onDone={done} onError={setError} />
            ))}
          </Group>
        </>
      ) : null}
    </div>
  );
}

function Group({ title, icon, empty, children }: { title: string; icon: ReactNode; empty: string; children: ReactNode[] }) {
  return (
    <section className="grid gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-muted">
        {icon}
        {title} · {children.length}
      </h3>
      {children.length ? <ul className="grid gap-2 lg:grid-cols-2">{children}</ul> : <p className="rounded-xl border border-dashed border-line bg-card px-3 py-4 text-center text-sm text-muted">{empty}</p>}
    </section>
  );
}

function NewPersonForm({ machines, onCreated, onCancel, onError }: { machines: MachineRef[]; onCreated: (text: string) => void; onCancel: () => void; onError: (text: string) => void }) {
  const profile = useProfile();
  const owner = profile.roles.includes("owner");
  const [role, setRole] = useState<Role>("operator");
  const [roles, setRoles] = useState<ManagerRole[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState(makePassword);
  const [show, setShow] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    // עובד: שם משתמש, בלי אימייל. מנהל: אימייל
    const login = role === "operator" ? { username, email: "" } : { username: "", email };
    const res = await createOperator({ data: { name, ...login, password, role, roles: role === "manager" ? roles : [], machineIds: role === "operator" ? picked : [] } });
    setBusy(false);
    if (!res.ok) {
      onError(res.error);
      return;
    }
    onCreated(
      role === "operator"
        ? `נוצר ${ROLE[role].label}: ${name}. מסרו לו את שם המשתמש ${username.trim().toLowerCase()} ואת הסיסמה שהוגדרה. אפשר להחליף אותה כאן בכל זמן.`
        : `נוצר ${ROLE[role].label}: ${name}. מסרו לו את האימייל ${email} ואת הסיסמה שהוגדרה. אפשר להחליף אותה כאן בכל זמן.`,
    );
  }

  return (
    <form
      className="grid gap-3 rounded-xl border-2 border-action bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <h3 className="font-semibold">משתמש חדש</h3>
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">תפקיד</legend>
        {(["operator", "manager"] as const).map((r) => (
          <label
            key={r}
            className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 ${role === r ? "border-action bg-action/10" : "border-line hover:bg-paper"}`}
          >
            <input type="radio" name="role" className="mt-1 size-4" checked={role === r} disabled={r === "manager" && !owner} onChange={() => setRole(r)} />
            <span>
              <span className="block font-semibold">{ROLE[r].label}</span>
              <span className="block text-xs text-muted">{r === "manager" && !owner ? "רק הבעלים מוסיף מנהל ונותן תפקידים" : ROLE[r].hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {role === "manager" ? <RolePicker value={roles} onChange={setRoles} /> : null}
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 text-sm">
          שם
          <TextInput value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
        </label>
        {role === "operator" ? (
          <label className="grid gap-1 text-sm">
            שם משתמש לכניסה (בלי אימייל)
            <TextInput dir="ltr" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={2} maxLength={30} autoComplete="off" placeholder="matan" />
          </label>
        ) : (
          <label className="grid gap-1 text-sm">
            אימייל לכניסה
            <TextInput type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
          </label>
        )}
        <label className="grid gap-1 text-sm">
          {role === "operator" ? "סיסמה (4 תווים לפחות — אפשר 4 ספרות)" : "סיסמה (8 תווים לפחות)"}
          <div className="flex gap-1">
            <OtherPasswordInput value={password} onChange={setPassword} show={show} label="סיסמה למשתמש החדש" minLength={MIN_PASSWORD[role]} required />
            <button type="button" aria-label={show ? "הסתרת הסיסמה" : "הצגת הסיסמה"} onClick={() => setShow((v) => !v)} className="grid size-12 place-items-center rounded-lg border border-line hover:bg-paper">
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
            <button type="button" onClick={() => setPassword(makePassword())} className="h-12 rounded-lg border border-line px-2 text-xs hover:bg-paper">
              חדשה
            </button>
          </div>
        </label>
      </div>
      {role === "operator" ? (
        <div className="grid gap-1">
          <p className="text-sm font-semibold">מכונות שהעובד רואה</p>
          <MachinePicker machines={machines} selected={picked} onChange={setPicked} />
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-lg bg-setup/60 px-3 py-2 text-sm">
          <ShieldCheck className="size-4 shrink-0" />
          מנהל רואה את כל המכונות ויכול להוסיף עובדים ומנהלים, לשנות שלבים, מדפסות והזמנות.
        </p>
      )}
      <div className="flex gap-2">
        <BarButton type="submit" disabled={busy}>
          {busy ? "יוצר…" : role === "manager" ? "יצירת מנהל" : "יצירת עובד"}
        </BarButton>
        <BarButton tone="ghost" onClick={onCancel}>
          ביטול
        </BarButton>
      </div>
    </form>
  );
}

/**
 * מכונות לפי שלב, עם "כל השלב". גם שלב פעיל בלי מכונות (בעלים 1.11: "נוסף שלב דו״צ אך לא נראה באפשרות הוספה לעובד") —
 * מוצג בשם השלב, ובשמירה נוצרת לו מכונה בשם הזה (STAGE_PICK)
 */
function MachinePicker({ machines, selected, onChange }: { machines: MachineRef[]; selected: string[]; onChange: (next: string[]) => void }) {
  const groups = useMemo(() => {
    const order = CENTERS.map((c) => c.id);
    const ids = [...new Set([...order, ...machines.map((m) => m.centerId)])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return ids.map((id) => {
      const list = machines.filter((m) => m.centerId === id);
      return { id, fresh: list.length === 0, list: list.length ? list : [{ id: `${STAGE_PICK}${id}`, name: centerName(id), centerId: id }] };
    });
  }, [machines]);
  if (groups.length === 0) return <p className="text-sm text-muted">אין עדיין מכונות. מוסיפים אותן בלשונית "שלבים".</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {groups.map((g) => {
        const all = g.list.every((m) => selected.includes(m.id));
        return (
          <fieldset key={g.id} className="rounded-lg border border-line p-2">
            <legend className="px-1 text-xs font-semibold">{centerName(g.id)}</legend>
            <label className="flex min-h-9 items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                className="size-4"
                checked={all}
                onChange={() => onChange(all ? selected.filter((id) => !g.list.some((m) => m.id === id)) : [...new Set([...selected, ...g.list.map((m) => m.id)])])}
              />
              כל השלב
            </label>
            {g.fresh ? <p className="text-xs text-muted">אין עדיין מכונה בשלב — בשמירה נוצרת מכונה בשם השלב</p> : null}
            {g.list.map((m) => (
              <label key={m.id} className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={selected.includes(m.id)}
                  onChange={() => onChange(selected.includes(m.id) ? selected.filter((x) => x !== m.id) : [...selected, m.id])}
                />
                {m.name}
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}

function PersonCard({
  person,
  self,
  lastManager,
  machines,
  hashAgents,
  suppliers = [],
  onDone,
  onError,
}: {
  person: Person;
  self: boolean;
  lastManager: boolean;
  machines: MachineRef[];
  /** הסוכנים מחשבשבת שבכרטיסי הלקוחות — לבחירת "הסוכן בחשבשבת" */
  hashAgents: HashAgentRef[];
  /** ספקים, לבחירת "משתמש של ספק חיצוני" */
  suppliers?: { id: string; name: string }[];
  onDone: (text: string) => void;
  onError: (text: string) => void;
}) {
  const profile = useProfile();
  const owner = profile.roles.includes("owner");
  const [panel, setPanel] = useState<"" | "machines" | "rename" | "password" | "role" | "roles" | "remove" | "signature">("");
  const [roles, setRolesDraft] = useState<ManagerRole[]>(person.roles);
  const [grants, setGrantList] = useState(person.machineIds);
  const [name, setName] = useState(person.displayName);
  const [password, setPassword] = useState("");
  const [current, setCurrent] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  /** הפיכה למנהל של עובד עם שם משתמש: אימייל לכניסה */
  const [email, setEmail] = useState("");
  /** שגיאה של הפעולה — בתוך הכרטיס, ליד הכפתור (ההודעה למעלה לא נראית כשגוללים) */
  const [cardError, setCardError] = useState("");
  const grantKey = person.machineIds.join(",");
  // אחרי שמירה הרשימה מהשרת מתעדכנת; מסנכרנים לפי התוכן, לא לפי זהות המערך
  useEffect(() => setGrantList(grantKey ? grantKey.split(",") : []), [grantKey]);

  const manager = person.role === "manager";
  const assigned = machines.filter((m) => person.machineIds.includes(m.id));
  const nextRole: Role = manager ? "operator" : "manager";
  const roleBlock = manager && self ? "מנהל לא מוריד את עצמו" : manager && lastManager ? "המנהל האחרון. קודם מוסיפים מנהל" : "";

  async function act(call: () => Promise<{ ok: true } | { ok: false; error: string } | { ok: true; data: unknown }>, text: string) {
    setBusy(true);
    setCardError("");
    const res = await call();
    setBusy(false);
    if (!res.ok) {
      setCardError(res.error);
      onError(res.error);
      return;
    }
    setPanel("");
    onDone(text);
  }

  /** סוכן (בעלים 1.11: עובד א — עובד וגם סוכן, גם בחשבשבת): ברשימות הסוכנים, והמספר שלו בחשבשבת */
  async function saveAgent(salesAgent: boolean, hashAgentNo: number) {
    setBusy(true);
    setCardError("");
    const res = await setMemberAgent({ data: { userId: person.userId, salesAgent, hashAgentNo } });
    setBusy(false);
    if (!res.ok) {
      setCardError(res.error);
      onError(res.error);
      return;
    }
    const hash = hashAgents.find((a) => a.no === hashAgentNo);
    onDone(
      [
        salesAgent ? `${person.displayName} ברשימות הסוכנים` : `${person.displayName} לא ברשימות הסוכנים`,
        hashAgentNo ? `הסוכן בחשבשבת: ${hash?.name || hashAgentNo}` : "",
        res.data.customers ? `שויכו אליו ${res.data.customers} לקוחות` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  const isAgent = person.salesAgent || (manager && person.roles.includes("sales"));

  const toggle = (p: typeof panel) => {
    setCardError("");
    setPanel((cur) => (cur === p ? "" : p));
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  /** עובד שנכנס עם שם משתמש — כמנהל נכנס עם אימייל (אותה סיסמה) */
  const needsEmail = !manager && Boolean(person.username);

  return (
    <li className={`rounded-xl border bg-card ${panel ? "border-action" : "border-line"}`}>
      <div className="flex items-start gap-3 p-3">
        <span className={`grid size-11 shrink-0 place-items-center rounded-full text-sm font-bold ${manager ? "bg-setup text-ink" : "bg-wait text-ink"}`} aria-hidden>
          {initials(person.displayName) || "?"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            {person.displayName}
            {self ? <span className="text-xs font-normal text-muted">(את/ה)</span> : null}
            <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${manager ? "bg-setup" : "bg-wait"}`}>{ROLE[person.role].label}</span>
            {manager && !person.roles.length ? <span className="rounded-md bg-hold px-1.5 py-0.5 text-[11px]">בלי תפקיד</span> : null}
            {manager
              ? person.roles.map((r) => (
                  <span key={r} className="rounded-md bg-action/10 px-1.5 py-0.5 text-[11px] text-action-ink">
                    {ROLE_LABEL[r]}
                  </span>
                ))
              : null}
            {person.salesAgent ? <span className="rounded-md bg-action/10 px-1.5 py-0.5 text-[11px] text-action-ink">סוכן</span> : null}
            {/* קישור לדף הסוכן על שמו (ניהול → מחירון → סוכנים) */}
            {person.agentLink ? (
              <span className="rounded-md bg-run px-1.5 py-0.5 text-[11px] text-run-ink" title={`קישור לדף הסוכן: ${person.agentLink}`}>
                סוכן שטח
              </span>
            ) : null}
          </p>
          <p className="truncate text-sm text-muted" dir="ltr" style={{ textAlign: "right" }}>
            {person.username ? `שם משתמש: ${person.username}` : person.email}
          </p>
          <p className="mt-1 text-xs text-muted">
            {manager
              ? "כל המכונות"
              : assigned.length
                ? `${assigned.length} מכונות: ${assigned.slice(0, 4).map((m) => m.name).join(" · ")}${assigned.length > 4 ? " …" : ""}`
                : "לא שויכו מכונות — העובד לא יראה עבודה"}
          </p>
          {manager ? (
            <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-sm" title="כשמישהו לוחץ &quot;שכחתי סיסמה&quot; במסך הכניסה, המנהל מקבל מייל עם קישור לקביעת סיסמה חדשה">
              <input
                type="checkbox"
                className="size-5"
                checked={person.getsRecovery}
                disabled={busy}
                onChange={(e) => {
                  const on = e.target.checked;
                  void act(() => setRecoveryReceiver({ data: { userId: person.userId, on } }), on ? `${person.displayName} יקבל במייל בקשות שחזור סיסמה` : `${person.displayName} לא יקבל יותר בקשות שחזור סיסמה`);
                }}
              />
              מקבל בקשות שחזור סיסמה במייל
            </label>
          ) : null}
          {manager ? (
            <label className="mt-1 flex w-fit cursor-pointer items-center gap-2 text-sm" title="מאשר או דוחה הזמנות ופעולות שהגיעו מהמייל (מסך ממתין לאישור). רק מנהל מורשה יכול להרשות">
              <input
                type="checkbox"
                className="size-5"
                checked={person.canApproveMail}
                disabled={busy}
                onChange={(e) => {
                  const on = e.target.checked;
                  void act(() => setMailApprover({ data: { userId: person.userId, on } }), on ? `${person.displayName} מורשה לאשר פעולות מהמייל` : `ההרשאה של ${person.displayName} לאשר פעולות מהמייל הוסרה`);
                }}
              />
              מאשר הזמנות ופעולות מהמייל
            </label>
          ) : null}
          {!manager && (suppliers.length || person.partnerId) ? (
            <label className="mt-1 flex w-fit flex-wrap items-center gap-2 text-sm" title="משתמש של ספק חיצוני רואה רק את התחנה שלו, סריקת המשטחים שיצאו אצלו, והתעודות שלו. בלי מחירים ובלי עבודות אחרות">
              משתמש של ספק חיצוני
              <select
                className="h-9 rounded-md border border-line bg-card px-2 text-sm"
                value={person.partnerId}
                disabled={busy}
                onChange={(e) => {
                  const to = e.target.value;
                  const who = suppliers.find((s) => s.id === to)?.name ?? "";
                  void act(() => setMemberPartner({ data: { userId: person.userId, partnerId: to } }), to ? `${person.displayName} הוא עכשיו משתמש של ${who}` : `${person.displayName} עובד של המפעל`);
                }}
              >
                <option value="">לא — עובד של המפעל</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {/* סוכן מכירות — גם עובד (בעלים 1.11: "הסוכן עובד א הוא גם עובד — צריך להוסיף במסך העובדים סימון שהוא סוכן") */}
          <label className="mt-1 flex w-fit cursor-pointer items-center gap-2 text-sm" title="מופיע ברשימות הסוכנים: קישורי סוכנים, הסוכן בכרטיס הלקוח ובשיוך לקוחות">
            <input type="checkbox" className="size-5" checked={person.salesAgent} disabled={busy} onChange={(e) => void saveAgent(e.target.checked, person.hashAgentNo)} />
            סוכן מכירות — מופיע ברשימות הסוכנים
          </label>
          {/* שקע של מודולים: הרשאות לאדם (מחסנאי — קבלת סחורה, מודול הרכש) */}
          <MemberGrants
            grants={person.moduleGrants}
            busy={busy}
            onSave={(grantId, on) => void act(() => setMemberGrant({ data: { userId: person.userId, grantId, on } }), on ? `${person.displayName}: הרשאה נוספה` : `${person.displayName}: ההרשאה הוסרה`)}
          />
          {hasModule(profile, "attendance") && !person.partnerId ? (
            <Suspense fallback={null}>
              <MemberAttendanceFields userId={person.userId} />
            </Suspense>
          ) : null}
          {isAgent ? (
            <label className="mt-1 flex w-fit flex-wrap items-center gap-2 text-sm">
              הסוכן בחשבשבת
              <select
                className="h-9 rounded-md border border-line bg-card px-2 text-sm"
                value={person.hashAgentNo || ""}
                disabled={busy}
                onChange={(e) => void saveAgent(person.salesAgent, Number(e.target.value) || 0)}
              >
                <option value="">— לא נקבע —</option>
                {hashAgents.map((a) => (
                  <option key={a.no} value={a.no}>
                    {a.no} · {a.name || "בלי שם"} ({a.customers} לקוחות)
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {/* טלפון הסוכן (הבעלים 14.12.2026: "מסך מיותר — יכול להיות בתוך כרטיס העובד אם מסומן שהוא סוכן מכירות"; היה ‎?tab=agents‎) */}
          {isAgent || person.agentCustomers > 0 ? <AgentPhoneField person={person} onDone={onDone} onError={onError} /> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-1 border-t border-line px-3 py-2">
        {!manager ? (
          <ActionChip active={panel === "machines"} onClick={() => toggle("machines")}>
            <Wrench className="size-4" />
            מכונות
          </ActionChip>
        ) : null}
        <ActionChip active={panel === "rename"} onClick={() => toggle("rename")}>
          <Pencil className="size-4" />
          שם
        </ActionChip>
        {manager ? (
          <ActionChip active={panel === "signature"} onClick={() => toggle("signature")}>
            <PenLine className="size-4" />
            חתימה{person.signature ? " ✓" : ""}
          </ActionChip>
        ) : null}
        <ActionChip active={panel === "password"} onClick={() => toggle("password")}>
          <KeyRound className="size-4" />
          סיסמה
        </ActionChip>
        {manager && owner ? (
          <ActionChip active={panel === "roles"} onClick={() => toggle("roles")}>
            <ShieldCheck className="size-4" />
            תפקידים
          </ActionChip>
        ) : null}
        <ActionChip active={panel === "role"} disabled={Boolean(roleBlock) || !owner} title={!owner ? "רק הבעלים" : roleBlock || undefined} onClick={() => toggle("role")}>
          <ShieldCheck className="size-4" />
          {manager ? "הפיכה לעובד" : "הפיכה למנהל"}
        </ActionChip>
        {!self ? (
          <ActionChip active={panel === "remove"} disabled={manager && lastManager} title={manager && lastManager ? "זה המנהל האחרון" : undefined} onClick={() => toggle("remove")}>
            <X className="size-4" />
            הסרה
          </ActionChip>
        ) : null}
      </div>

      {panel === "signature" ? (
        <div className="grid gap-2 border-t border-line p-3 text-sm" aria-label="חתימה">
          <p className="text-muted">
            {person.signature
              ? "החתימה מופיעה ב־C.O.C ש" + person.displayName + " מנפיק."
              : "אין חתימה: ב־C.O.C שהוא מנפיק כתוב \"אושר דיגיטלית ע״י " + person.displayName + "\" עם התפקיד והשעה."}
          </p>
          {person.signature ? (
            <div className="w-fit rounded border border-line bg-white p-2 text-center text-xs font-semibold text-title">
              <img src={person.signature} alt={`החתימה של ${person.displayName}`} className="mx-auto h-14 max-w-60 object-contain" />
              {SIGNATURE_COMPANY}
            </div>
          ) : null}
          <p className="text-xs text-muted">אפשר צילום מהטלפון: הרקע מתנקה לבד ונשמר שקוף.</p>
          <div className="flex flex-wrap gap-2">
            <label className={`inline-flex h-11 cursor-pointer items-center rounded-lg border border-line px-3 font-semibold ${busy ? "pointer-events-none opacity-50" : ""}`}>
              {person.signature ? "החלפת חתימה" : "העלאת תמונת חתימה"}
              <input
                type="file"
                accept="image/png,image/jpeg"
                className="sr-only"
                aria-label={`תמונת החתימה של ${person.displayName}`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void signatureImage(file)
                    .then((image) => {
                      if (!image) return setCardError("לא נמצאה חתימה בתמונה. צלמו אותה מקרוב, על נייר בהיר");
                      return act(() => setMemberSignature({ data: { userId: person.userId, image } }), `החתימה של ${person.displayName} נשמרה`);
                    })
                    .catch(() => setCardError("התמונה לא נפתחה. נסו קובץ PNG או JPG"));
                }}
              />
            </label>
            {person.signature ? (
              <BarButton tone="ghost" disabled={busy} onClick={() => void act(() => setMemberSignature({ data: { userId: person.userId, image: "" } }), `החתימה של ${person.displayName} הוסרה`)}>
                הסרה
              </BarButton>
            ) : null}
          </div>
        </div>
      ) : null}

      {panel === "machines" ? (
        <div className="grid gap-2 border-t border-line p-3">
          <MachinePicker machines={machines} selected={grants} onChange={setGrantList} />
          <div className="flex gap-2">
            <BarButton disabled={busy} onClick={() => void act(() => setGrants({ data: { userId: person.userId, machineIds: grants } }), `המכונות של ${person.displayName} נשמרו`)}>
              שמירת מכונות
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              ביטול
            </BarButton>
          </div>
        </div>
      ) : null}

      {panel === "rename" ? (
        <form
          className="flex gap-2 border-t border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => renameMember({ data: { userId: person.userId, name } }), `השם עודכן ל${name}`);
          }}
        >
          <TextInput value={name} onChange={(e) => setName(e.target.value)} aria-label="שם תצוגה" autoFocus />
          <BarButton type="submit" disabled={busy || name.trim().length < 2}>
            <Check className="size-4" />
            שמירה
          </BarButton>
        </form>
      ) : null}

      {panel === "password" && self ? (
        <form
          className="grid gap-2 border-t border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const res = await authClient.changePassword({ currentPassword: current, newPassword: password, revokeOtherSessions: false });
              if (res.error) return { ok: false as const, error: res.error.code === "INVALID_PASSWORD" ? "הסיסמה הנוכחית שגויה" : res.error.message || "החלפת הסיסמה נכשלה" };
              setCurrent("");
              setPassword("");
              return { ok: true as const };
            }, "הסיסמה שלך הוחלפה. בכניסה הבאה משתמשים בחדשה.");
          }}
        >
          <p className="text-xs text-muted">הסיסמה הקיימת לא נשמרת בשום מקום שאפשר לקרוא — רק מוצפנת. לכן מחליפים אותה, עם הסיסמה הנוכחית לאישור.</p>
          <PasswordInput value={current} onChange={setCurrent} show={showPw} label="הסיסמה הנוכחית" autoComplete="current-password" />
          <div className="flex gap-1">
            <PasswordInput value={password} onChange={setPassword} show={showPw} label="סיסמה חדשה (8+)" autoComplete="new-password" />
            <button type="button" onClick={() => setShowPw((v) => !v)} className="grid h-12 w-12 shrink-0 place-items-center rounded-lg border border-line hover:bg-paper" aria-label={showPw ? "הסתרת הסיסמאות" : "הצגת הסיסמאות"}>
              {showPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
            <button type="button" onClick={() => { setPassword(makePassword()); setShowPw(true); }} className="h-12 rounded-lg border border-line px-3 text-sm hover:bg-paper">
              יצירה
            </button>
          </div>
          <div className="flex gap-2">
            <BarButton type="submit" disabled={busy || !current || password.length < 8}>
              החלפת סיסמה
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              ביטול
            </BarButton>
          </div>
        </form>
      ) : null}

      {panel === "password" && !self ? (
        <form
          className="grid gap-2 border-t border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => resetPassword({ data: { userId: person.userId, password } }), `הסיסמה של ${person.displayName} הוחלפה. מסרו לו אותה.`);
          }}
        >
          <div className="flex gap-1">
            <OtherPasswordInput value={password} onChange={setPassword} show={showPw} label={manager ? "סיסמה חדשה (8+)" : "סיסמה חדשה (4+, אפשר 4 ספרות)"} />
            <button type="button" onClick={() => setShowPw((v) => !v)} className="grid h-12 w-12 shrink-0 place-items-center rounded-lg border border-line hover:bg-paper" aria-label={showPw ? "הסתרת הסיסמה" : "הצגת הסיסמה"}>
              {showPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
            <button type="button" onClick={() => { setPassword(makePassword()); setShowPw(true); }} className="h-12 rounded-lg border border-line px-3 text-sm hover:bg-paper">
              יצירה
            </button>
          </div>
          <div className="flex gap-2">
            <BarButton type="submit" disabled={busy || password.length < MIN_PASSWORD[manager ? "manager" : "operator"]}>
              החלפת סיסמה
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              ביטול
            </BarButton>
          </div>
        </form>
      ) : null}

      {panel === "roles" ? (
        <div className="grid gap-2 border-t border-line bg-setup/30 p-3 text-sm" aria-label="תפקידים">
          <RolePicker value={roles} onChange={setRolesDraft} />
          <div className="flex gap-2">
            <BarButton disabled={busy || !roles.length} onClick={() => void act(() => setMemberRoles({ data: { userId: person.userId, roles } }), `התפקידים של ${person.displayName}: ${roles.map((r) => ROLE_LABEL[r]).join(", ")}`)}>
              שמירת תפקידים
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              <X className="size-4" />
              ביטול
            </BarButton>
          </div>
        </div>
      ) : null}

      {panel === "role" ? (
        <div className="grid gap-2 border-t border-line bg-setup/30 p-3 text-sm" role="alertdialog" aria-label="שינוי תפקיד">
          <p>
            {nextRole === "manager"
              ? `להפוך את ${person.displayName} למנהל? מנהל רואה את כל המכונות, ושיוך המכונות שלו יימחק. בוחרים לו תפקידים — בלי תפקיד הוא לא רואה מסכי ניהול.`
              : `להפוך את ${person.displayName} לעובד? הוא יאבד גישה לניהול, ויראה רק מכונות שתשייכו לו.`}
          </p>
          {nextRole === "manager" ? (
            <>
              {needsEmail ? (
                <label className="grid gap-1">
                  <span className="font-semibold">אימייל לכניסה</span>
                  <span className="text-xs text-muted">מנהל נכנס עם אימייל, לא עם שם משתמש ({person.username}). הסיסמה נשארת אותה סיסמה.</span>
                  <input type="email" dir="ltr" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2 text-start" />
                </label>
              ) : null}
              <RolePicker value={roles} onChange={setRolesDraft} />
            </>
          ) : null}
          {cardError ? (
            <p className="font-semibold text-hold-ink" role="alert">
              {cardError}
            </p>
          ) : null}
          <div className="flex gap-2">
            <BarButton
              disabled={busy || (nextRole === "manager" && ((needsEmail && !emailOk) || !roles.length))}
              onClick={() =>
                void act(
                  () => setMemberRole({ data: { userId: person.userId, role: nextRole, email: email.trim(), roles } }),
                  nextRole === "manager"
                    ? `${person.displayName} עכשיו מנהל · ${roles.map((r) => ROLE_LABEL[r]).join(", ")}${needsEmail ? ` · נכנס עם ${email.trim()}` : ""}`
                    : `${person.displayName} עכשיו ${ROLE[nextRole].label}`,
                )
              }
            >
              כן, להפוך ל{ROLE[nextRole].label}
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              <X className="size-4" />
              ביטול
            </BarButton>
          </div>
        </div>
      ) : null}

      {panel === "remove" ? (
        <div className="grid gap-2 border-t border-line bg-hold/40 p-3 text-sm" role="alertdialog" aria-label="הסרת משתמש">
          <p>
            {`להסיר את ${person.displayName}? הכניסה שלו תיחסם והוא ייצא מרשימת העובדים. השם שלו יישאר בהיסטוריה (פקעות, תחנות ותנועות) דרך טבלת משתמשי העבר, שהיא נעולה ואי אפשר לנהל אותה. אי אפשר לבטל הסרה; אם הוא חוזר — פותחים לו משתמש חדש.`}
          </p>
          <div className="flex gap-2">
            <BarButton disabled={busy} onClick={() => void act(() => removeMember({ data: { userId: person.userId } }), `${person.displayName} הוסר. השם שלו נשאר בהיסטוריה`)}>
              כן, להסיר
            </BarButton>
            <BarButton tone="ghost" onClick={() => setPanel("")}>
              <X className="size-4" />
              ביטול
            </BarButton>
          </div>
        </div>
      ) : null}
      {cardError && panel !== "role" ? (
        <p className="border-t border-line px-3 py-2 text-sm font-semibold text-hold-ink" role="alert">
          {cardError}
        </p>
      ) : null}
    </li>
  );
}

function ActionChip({ active, disabled, title, onClick, children }: { active: boolean; disabled?: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-action disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? "bg-action/10 font-semibold text-action-ink" : "hover:bg-paper"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * סיסמה של משתמש אחר — עובד / מנהל שהמנהל קובע לו (בעלים 1.11: "יש בקשה לשמירת סיסמא שאינה קשורה למיקום הנכון בכניסה
 * הראשית"). שדה טקסט עם נקודות (masked-text), לא type="password": Chrome לא מציע לתוכו את הסיסמה השמורה של המנהל ולא
 * מציע לשמור אותה כסיסמת הכניסה שלו. הסיסמה של המנהל עצמו — PasswordInput, שם הדפדפן כן צריך לזהות אותה
 */
function OtherPasswordInput({ value, onChange, show, label, minLength, required }: { value: string; onChange: (v: string) => void; show: boolean; label: string; minLength?: number; required?: boolean }) {
  return (
    <input
      dir="ltr"
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={label}
      aria-label={label}
      minLength={minLength}
      required={required}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      data-1p-ignore
      data-lpignore="true"
      data-form-type="other"
      className={`h-12 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 font-mono outline-none focus:border-action ${show ? "" : "masked-text"}`}
    />
  );
}

function PasswordInput({ value, onChange, show, label, autoComplete }: { value: string; onChange: (v: string) => void; show: boolean; label: string; autoComplete: string }) {
  return (
    <input
      dir="ltr"
      type={show ? "text" : "password"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={label}
      aria-label={label}
      autoComplete={autoComplete}
      className="h-12 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 font-mono outline-none focus:border-action"
    />
  );
}

/** תפקידי מנהל: אחד או כמה (הוא רואה את האיחוד). רק הבעלים קובע */
function RolePicker({ value, onChange }: { value: ManagerRole[]; onChange: (next: ManagerRole[]) => void }) {
  return (
    <fieldset className="grid gap-1 sm:grid-cols-2">
      <legend className="mb-1 text-sm font-semibold">תפקידים</legend>
      {MANAGER_ROLES.map((r) => (
        <label key={r} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 ${value.includes(r) ? "border-action bg-action/10" : "border-line"}`}>
          <input type="checkbox" className="mt-1 size-4" checked={value.includes(r)} onChange={(e) => onChange(e.target.checked ? [...value, r] : value.filter((x) => x !== r))} />
          <span>
            <span className="block text-sm font-semibold">{ROLE_LABEL[r]}</span>
            <span className="block text-xs text-muted">{ROLE_HINT[r]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * טלפון הסוכן בכרטיס העובד: עובד שסומן "סוכן מכירות" (או מכירות), או שהוא הסוכן של לקוחות. הבוט והמשלוחים מעדכנים אותו לאן נוסעים
 * (api/deliveries-plan.ts setAgentPhone — לפי העובד). אדם משנה כל ערך; ריק לא נשמר
 */
function AgentPhoneField({ person, onDone, onError }: { person: Person; onDone: (text: string) => void; onError: (text: string) => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  return (
    <label className="mt-1 flex w-fit flex-wrap items-center gap-2 text-sm">
      {t("agph.cardLabel")}
      <input
        key={person.phone}
        type="tel"
        dir="ltr"
        defaultValue={person.phone}
        placeholder="050-0000000"
        disabled={busy}
        aria-label={t("agph.phoneOf", { name: person.displayName })}
        className="h-9 w-40 rounded-md border border-line bg-card px-2 text-sm"
        onBlur={async (e) => {
          const phone = e.target.value.trim();
          if (phone === person.phone || !phone) return;
          setBusy(true);
          const r = await setAgentPhone({ data: { userId: person.userId, agent: "", phone } });
          setBusy(false);
          if (r.ok) onDone(t("agph.saved", { name: person.displayName }));
          else onError(r.error);
        }}
      />
      {person.agentCustomers ? <span className="text-xs text-muted">{t("agph.customers", { n: person.agentCustomers })}</span> : null}
    </label>
  );
}
