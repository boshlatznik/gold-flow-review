import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Note, Shell, useProfile } from "@/components/mes-ui";
import { createCustomer, findCustomerMatches, getCustomerIntake, listAgents, registryLookup, updateCustomer, type CustomerMatch, type RegistryAnswer } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { fmtDate } from "@/lib/mes/rules/dates";
import { CURRENCIES, INCOTERMS } from "@/lib/mes/rules/delivery-pack";
import { PAYMENT_TERMS } from "@/lib/mes/rules/payment-terms";
import { hasRole, salesOnly } from "@/lib/mes/rules/roles";
import { writeTrail } from "@/lib/nav/trail";
import { CustomerRemove } from "@/components/customer-remove";
import { intakeProblem, MAX_CONTACTS, type IntakeCard, type IntakeContact, type IntakePlace } from "@/lib/mes/rules/customer-intake";
import type { RegistryHit } from "@/lib/mes/company-lookup";
import { HashCounter } from "@/components/hash-counter";
import { HESHIN } from "@/lib/mes/rules/hash-limits";
import { WaSignCard } from "@/components/wa-sign-card";
import { CustomerShipTabs, emptyPlace } from "@/components/customer-ship-tabs";
import { useT } from "@/lib/i18n";


const FIELD = "h-11 w-full rounded-xl border-[1.5px] border-[#e7e2d6] bg-white px-3 text-[15px] text-[#111] outline-none focus:border-[#c39540]";
/** שדה שמולא מהרשם — רקע זהב בהיר (כמו בסקיצה) */
const FILLED = FIELD.replace("border-[#e7e2d6] bg-white", "border-[#e3d3a8] bg-[#fbf6ea]");
const LABEL = "grid gap-1 text-[12px] font-semibold text-[#6b6458]";
const CARD = "rounded-[20px] border-[1.5px] border-[#e7e2d6] bg-white p-4 sm:p-5";
/** בחירה — 44, כמו השדות: שורה אחת, גובה אחד (בעלים 25.10) */
const PILL = "inline-flex h-11 items-center rounded-full border-[1.5px] px-4 text-[14px] font-medium";
const PILL_ON = "border-[#111] bg-[#111] text-white";
const PILL_OFF = "border-[#e7e2d6] bg-white text-[#111]";
const GOLD = "linear-gradient(90deg,#c39540,#f2d47f,#c99b45)";

const EMPTY_CONTACT: IntakeContact = { name: "", role: "", phone: "", email: "" };
type Company = Pick<IntakeCard, "name" | "taxId" | "customerNo" | "address" | "city" | "phone" | "email"> & { noteEmails: string };
/**
 * כרטיס החשבון בחשבשבת (HESHIN) לקוח חדש מקבל מהכרטיס כאן: שם, כתובת ומייל עד 50, עיר 20, טלפון 30. גבול רך (CTO 24.11, תוכנית C): הנהג,
 * המפה והמייל צריכים את הטקסט המלא — המסך רק אומר מה יישמר בחשבשבת (נחתך בגבול מילה בשליחה, עם הערה)
 */
const HASH_SOFT: Partial<Record<keyof Company, number>> = { name: HESHIN.name.len, address: HESHIN.address.len, city: HESHIN.city.len, phone: HESHIN.phone.len, email: HESHIN.email.len };

const COMPANY_FIELDS: { key: keyof Company; label: string; ltr?: boolean; wide?: boolean }[] = [
  { key: "name", label: "שם (כמו ברשם)", wide: true },
  { key: "taxId", label: "ח.פ. / עוסק מורשה", ltr: true },
  { key: "customerNo", label: "מס׳ לקוח בחשבשבת", ltr: true },
  { key: "address", label: "כתובת", wide: true },
  { key: "city", label: "עיר" },
  { key: "phone", label: "טלפון", ltr: true },
  { key: "email", label: "מייל למסמכים", ltr: true },
  { key: "noteEmails", label: "מיילים לקבלת תעודות משלוח (כמה: מופרדים בפסיק)", ltr: true, wide: true },
];

/**
 * הטופס של הקליטה, גם לעריכת לקוח קיים (editId; בעלים 31.10.2026: "לחיצה על לקוח צריכה לתת אפשרות עריכה עם כל המידע
 * שקיים בפתיחת חדש"). בעריכה: בלי איתור ברשם ובלי אזהרת כפילות, והשם לא משתנה (ההזמנות קשורות אליו).
 */
export function CustomerIntakePage({ name, back: backTo, editId }: { name?: string; back?: string; editId?: string }) {
  const profile = useProfile();
  const { t } = useT();
  const navigate = useNavigate();
  const router = useRouter();
  const ownAgent = salesOnly(profile);
  const back = backTo ?? "";

  const [q, setQ] = useState(name ?? "");
  const [answer, setAnswer] = useState<RegistryAnswer | null>(null);
  const [looking, setLooking] = useState(false);
  const [picked, setPicked] = useState("");
  const [company, setCompany] = useState<Company>({ name: name ?? "", taxId: "", customerNo: "", address: "", city: "", phone: "", email: "", noteEmails: "" });
  const [fromRegistry, setFromRegistry] = useState<Set<keyof Company>>(new Set());
  const [contacts, setContacts] = useState<IntakeContact[]>([{ ...EMPTY_CONTACT }]);
  const [terms, setTerms] = useState("");
  const [otherTerms, setOtherTerms] = useState(false);
  const [agents, setAgents] = useState<{ userId: string; name: string }[]>([]);
  const [agentUserId, setAgentUserId] = useState("");
  const [docLang, setDocLang] = useState("");
  const [autoMail, setAutoMail] = useState(false);
  const [foreign, setForeign] = useState(false);
  const [currency, setCurrency] = useState("USD");
  const [incoterms, setIncoterms] = useState("EXW");
  const [hsCode, setHsCode] = useState("");
  // מקומות האספקה, טאב לכל מקום (הבעלים 15.12); הראשון = ברירת המחדל
  const [places, setPlaces] = useState<IntakePlace[]>([emptyPlace()]);
  const [matches, setMatches] = useState<CustomerMatch[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** בעריכה: הכרטיס נטען (עד אז אין שמירה) */
  const [loaded, setLoaded] = useState(!editId);
  // חץ החזרה לא זורק כרטיס שהוקלד בלי לשאול (בעלים 3.11.2026). בעריכה — מהרגע שהכרטיס נטען
  const cardNow = JSON.stringify({ company, contacts, terms, agentUserId, docLang, autoMail, foreign, currency, incoterms, hsCode, places });
  const savedCard = useRef("");
  useEffect(() => {
    if (loaded && !savedCard.current) savedCard.current = cardNow;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  const leaveOk = () => !savedCard.current || savedCard.current === cardNow || window.confirm("בכרטיס הלקוח יש פרטים שלא נשמרו. לעזוב בלי לשמור?");

  useEffect(() => {
    if (!ownAgent) void listAgents().then((res) => res.ok && setAgents(res.data));
    if (!editId && name && name.trim().length >= 2) void lookup(name);
    // לקוח קיים: כל מה שבכרטיס שלו
    if (editId) {
      void getCustomerIntake({ data: editId }).then((res) => {
        if (!res.ok) return setError(res.error);
        const c = res.data;
        setCompany({ name: c.name, taxId: c.taxId, customerNo: c.customerNo, address: c.address, city: c.city, phone: c.phone, email: c.email, noteEmails: c.noteEmails ?? "" });
        setContacts(c.contacts.length ? c.contacts : [{ ...EMPTY_CONTACT }]);
        setTerms(c.paymentTerms);
        setOtherTerms(Boolean(c.paymentTerms) && !(PAYMENT_TERMS as readonly string[]).includes(c.paymentTerms));
        setAgentUserId(c.agentUserId);
        setDocLang(c.docLang);
        setAutoMail(Boolean(c.autoMail));
        setForeign(c.foreign);
        if (c.currency) setCurrency(c.currency);
        if (c.incoterms) setIncoterms(c.incoterms);
        setHsCode(c.hsCode);
        setPlaces(c.places?.length ? c.places : [{ ...emptyPlace(), ...c.ship }]);
        setLoaded(true);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // לקוח שכבר קיים: אותו ח.פ. או שם דומה — בודקים תוך כדי הקלדה
  useEffect(() => {
    const t = setTimeout(() => {
      if (editId) return;
      if (company.name.trim().length < 2 && company.taxId.replace(/\D/g, "").length < 8) return setMatches([]);
      void findCustomerMatches({ data: { name: company.name, taxId: foreign ? "" : company.taxId } }).then((res) => res.ok && setMatches(res.data));
    }, 400);
    return () => clearTimeout(t);
  }, [company.name, company.taxId, foreign, editId]);

  async function lookup(text = q) {
    if (text.trim().length < 2) return;
    setLooking(true);
    const res = await registryLookup({ data: { q: text } });
    setLooking(false);
    if (!res.ok) return setError(res.error);
    setAnswer(res.data);
    // חיפוש לפי מספר שלא נמצא ברשם (עוסק מורשה): המספר נכנס לשדה ח.פ.
    if (!res.data.hits.length && res.data.idValid) setCompany((c) => ({ ...c, taxId: c.taxId || text.replace(/\D/g, "") }));
  }

  function fill(hit: RegistryHit) {
    setPicked(hit.taxId);
    setCompany((c) => ({ ...c, name: hit.name, taxId: hit.taxId, address: hit.address || c.address, city: hit.city || c.city }));
    setFromRegistry(new Set<keyof Company>(["name", "taxId", ...(hit.address ? (["address"] as const) : []), ...(hit.city ? (["city"] as const) : [])]));
  }

  function setField(key: keyof Company, value: string) {
    setCompany((c) => ({ ...c, [key]: value }));
    setFromRegistry((s) => {
      if (!s.has(key)) return s;
      const next = new Set(s);
      next.delete(key);
      return next;
    });
  }

  function leaveWith(name: string) {
    if (back) {
      router.history.push(`${back}${back.includes("?") ? "&" : "?"}customer=${encodeURIComponent(name)}`);
      return;
    }
    void navigate({ to: "/customers" });
  }

  const card: IntakeCard = {
    ...company,
    contacts: contacts.filter((c) => c.name || c.phone || c.email),
    paymentTerms: terms,
    agentUserId,
    docLang,
    autoMail,
    foreign,
    currency: foreign ? currency : "",
    incoterms: foreign ? incoterms : "",
    hsCode,
    ship: { address: places[0]?.address ?? "", hours: places[0]?.hours ?? "", needsCoord: Boolean(places[0]?.needsCoord), coordHours: places[0]?.needsCoord ? places[0].coordHours : 0 },
    places: places.map((p) => ({ ...p, coordHours: p.needsCoord ? p.coordHours : 0 })),
  };

  async function save() {
    const problem = intakeProblem(card);
    if (problem) return setError(problem);
    setBusy(true);
    const res = editId ? await updateCustomer({ data: { ...card, id: editId } }) : await createCustomer({ data: card });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    leaveWith(res.data.name);
  }

  const sameTax = matches.find((m) => m.reason === "taxId");
  return (
    <Shell title={editId ? "עריכת לקוח" : "לקוח חדש"} backTo={back ? undefined : "/customers"} leaveOk={leaveOk} onBack={back ? () => {
      if (!leaveOk()) return;
      writeTrail([]);
      router.history.push(back);
    } : undefined} hint="איתור ברשם החברות והשותפויות לפי ח.פ. או שם, ומילוי הפרטים משם. עוסק מורשה (אדם פרטי) לא נמצא במאגר הפתוח — ממלאים ידנית, וספרת הביקורת נבדקת. לקוח שכבר קיים — בוחרים אותו, לא פותחים שוב.">
      <div className="flex flex-1 p-3">
        <div className="grid w-full max-w-[980px] content-start gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-extrabold">{editId ? company.name || "עריכת לקוח" : "לקוח חדש"}</h1>
            <div className="ms-auto flex gap-2">
              <button type="button" className="h-11 rounded-2xl border-[1.5px] border-[#d9d3c4] bg-white px-5 text-[15px] font-semibold" onClick={() => (back ? router.history.push(back) : void navigate({ to: "/customers" }))}>
                ביטול
              </button>
              <button type="button" disabled={busy || !loaded} className="h-11 rounded-2xl bg-[#111] px-5 text-[15px] font-semibold text-white disabled:opacity-50" onClick={() => void save()}>
                {back ? "שמירה וחזרה" : "שמירת הלקוח"}
              </button>
            </div>
          </div>

          {editId ? null : (
          <section className={CARD} aria-label="איתור ברשם">
            <h2 className="mb-3 text-[18px] font-bold">איתור ברשם החברות והשותפויות</h2>
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void lookup();
              }}
            >
              <input className={`${FIELD} min-w-0 flex-[1_1_320px]`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="ח.פ. / מספר שותפות, או שם החברה" aria-label="חיפוש ברשם" />
              <button type="submit" disabled={looking} className="h-11 rounded-2xl border-[1.5px] border-[#c39540] px-5 text-[15px] font-semibold text-[#111] disabled:opacity-60" style={{ background: GOLD }}>
                {looking ? "מחפש…" : "חיפוש"}
              </button>
            </form>
            {answer ? (
              <div className="mt-3 grid gap-2">
                {answer.hits.map((h) => (
                  <div key={h.taxId} className={`flex flex-wrap items-center gap-3 rounded-2xl border-[1.5px] px-4 py-3 ${picked === h.taxId ? "border-[#c39540] bg-[#fbf6ea]" : "border-[#e7e2d6]"}`}>
                    <div className="min-w-0 flex-[1_1_300px]">
                      <div className="text-[15px] font-bold">{h.name}</div>
                      <div className="text-[13px] text-[#6b6458]">
                        ח.פ. <bdi dir="ltr">{h.taxId}</bdi> · <span className={h.active ? "text-[#1e5b3c]" : "font-semibold text-[#9a3412]"}>{h.status || "—"}</span>
                        {h.address || h.city ? ` · ${[h.address, h.city].filter(Boolean).join(", ")}` : ""}
                      </div>
                    </div>
                    <button type="button" className={`${PILL} ${picked === h.taxId ? PILL_ON : PILL_OFF}`} onClick={() => fill(h)}>
                      {picked === h.taxId ? "מולא מהרשם ✓" : "מילוי הפרטים מהרשם"}
                    </button>
                  </div>
                ))}
                {!answer.hits.length ? (
                  <p className="text-[14px] text-[#6b6458]">
                    {answer.idValid === true
                      ? "המספר תקין (ספרת ביקורת), אבל לא נמצא ברשם — כנראה עוסק מורשה. ממלאים ידנית."
                      : answer.idValid === false
                        ? "המספר לא תקין — ספרת הביקורת לא מתאימה. בדקו את המספר."
                        : "לא נמצא ברשם. ממלאים ידנית (עוסק מורשה / חו״ל), או מחפשים לפי ח.פ."}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 text-[13px] text-[#6b6458]">עוסק מורשה (אדם פרטי) לא נמצא במאגר הפתוח — ממלאים ידנית; ספרת הביקורת של המספר נבדקת.</p>
            )}
          </section>
          )}

          {!editId && matches.length ? (
            <section role="status" className="grid gap-2 rounded-2xl border-[1.5px] border-[#f0c9a8] bg-[#fdf3ea] px-4 py-3 text-[14px] text-[#5a3a20]">
              <b className="text-[#7a3a10]">{sameTax ? "יש כבר לקוח עם אותו ח.פ." : "יש כבר לקוח דומה במערכת"}</b>
              {matches.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-[1_1_300px]">
                    „{m.name}”{m.city ? ` · ${m.city}` : ""} — {m.orders ? `${heNum(m.orders)} הזמנות, אחרונה ${fmtDate(m.lastOrder)}` : "בלי הזמנות"}
                    {m.reason === "taxId" ? " · אותו ח.פ." : ""}
                  </span>
                  {m.mine ? (
                    <button type="button" className="h-11 rounded-2xl border-[1.5px] border-[#e3d3a8] bg-white px-4 text-[14px] font-semibold" onClick={() => leaveWith(m.name)}>
                      זה הוא — לבחור אותו
                    </button>
                  ) : (
                    <span className="text-[13px]">לקוח של סוכן אחר</span>
                  )}
                </div>
              ))}
            </section>
          ) : null}

          <section className={CARD} aria-label="פרטי החברה">
            <h2 className="mb-3 text-[18px] font-bold">פרטי החברה</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              {COMPANY_FIELDS.filter((f) => f.key !== "noteEmails").map((f) => (
                <label key={f.key} className={`${LABEL} ${f.wide ? "sm:col-span-2" : ""}`}>
                  {f.label}
                  <input
                    className={fromRegistry.has(f.key) ? FILLED : FIELD}
                    dir={f.ltr ? "ltr" : undefined}
                    value={company[f.key]}
                    // מס׳ הלקוח בחשבשבת לא מוקלד (בעלים 1.11: "זה שדה שנמשך אוטומטית") — מתמלא מחשבשבת
                    disabled={(Boolean(editId) && f.key === "name") || f.key === "customerNo"}
                    placeholder={f.key === "customerNo" ? "יתמלא אוטומטית מחשבשבת" : undefined}
                    title={
                      f.key === "customerNo"
                        ? "נמשך מחשבשבת ולא משתנה כאן. לקוח חדש מקבל את המספר כשתעודת המשלוח הראשונה שלו נקלטת בחשבשבת"
                        : editId && f.key === "name"
                          ? "השם לא משתנה כאן — ההזמנות וההצעות קשורות אליו"
                          : undefined
                    }
                    onChange={(e) => setField(f.key, e.target.value)}
                  />
                  {HASH_SOFT[f.key] ? <HashCounter value={company[f.key]} limit={HASH_SOFT[f.key]!} /> : null}
                </label>
              ))}
            </div>
            {/* בעלים 16.11: "בכרטיס הלקוח יהיה אפשרות בחירת המייל והאם שליחה אוטומטית - בשליחה אוטומטית הוא יקבל קישור לחתימה";
                "לכל הלקוחות צריכה להיות האפשרות, אם מדליקים נפתחת תיבה להוספת כתובת מייל" */}
            <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-5" checked={autoMail} onChange={(e) => setAutoMail(e.target.checked)} />
              שליחת תעודת משלוח אוטומטית במייל, עם קישור לחתימה
            </label>
            {autoMail || company.noteEmails.trim() ? (
              <label className={`${LABEL} mt-2`}>
                מיילים לקבלת תעודות משלוח (כמה: מופרדים בפסיק)
                <input
                  className={FIELD}
                  dir="ltr"
                  value={company.noteEmails}
                  autoFocus={autoMail && !company.noteEmails.trim()}
                  placeholder="user5@example.com, user6@example.com"
                  onChange={(e) => setField("noteEmails", e.target.value)}
                />
              </label>
            ) : null}
            {/* "חותם בוואטסאפ" (הבעלים 2.12): ללקוח קיים, נשמר לבד */}
            {editId && company.name ? <div className="mt-3"><WaSignCard customer={company.name} /></div> : null}
          </section>

          <section className={CARD} aria-label="אנשי קשר">
            <h2 className="mb-3 text-[18px] font-bold">איש קשר</h2>
            <div className="grid gap-3">
              {contacts.map((c, i) => (
                <div key={i} className="grid gap-3 sm:grid-cols-4">
                  {(["name", "role", "phone", "email"] as const).map((k) => (
                    <label key={k} className={LABEL}>
                      {{ name: "שם", role: "תפקיד", phone: "טלפון", email: "מייל" }[k]}
                      <input
                        className={FIELD}
                        dir={k === "phone" || k === "email" ? "ltr" : undefined}
                        value={c[k]}
                        onChange={(e) => setContacts((list) => list.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))}
                        aria-label={`${{ name: "שם", role: "תפקיד", phone: "טלפון", email: "מייל" }[k]} איש קשר ${i + 1}`}
                      />
                    </label>
                  ))}
                </div>
              ))}
            </div>
            {contacts.length < MAX_CONTACTS ? (
              <button type="button" className="mt-3 text-[14px] font-semibold text-[#8a6a22]" onClick={() => setContacts((list) => [...list, { ...EMPTY_CONTACT }])}>
                + איש קשר נוסף
              </button>
            ) : null}
          </section>

          <section className={CARD} aria-label="תנאים">
            <h2 className="mb-3 text-[18px] font-bold">תנאים</h2>
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <span className="text-[12px] font-semibold text-[#6b6458]">תנאי תשלום</span>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="תנאי תשלום">
                  {PAYMENT_TERMS.map((t) => (
                    <button key={t} type="button" role="radio" aria-checked={!otherTerms && terms === t} className={`${PILL} ${!otherTerms && terms === t ? PILL_ON : PILL_OFF}`} onClick={() => (setOtherTerms(false), setTerms(t))}>
                      {t}
                    </button>
                  ))}
                  <button type="button" role="radio" aria-checked={otherTerms} className={`${PILL} ${otherTerms ? PILL_ON : PILL_OFF}`} onClick={() => (setOtherTerms(true), setTerms(""))}>
                    אחר…
                  </button>
                </div>
                {otherTerms ? <input className={`${FIELD} max-w-sm`} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="למשל: שוטף + 75" aria-label="תנאי תשלום אחרים" /> : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={LABEL}>
                  סוכן מכירות
                  {ownAgent ? (
                    <input className={`${FIELD} bg-[#f7f5f0]`} value={`${profile.displayName || "אני"} (הלקוח נרשם עליך)`} readOnly />
                  ) : (
                    <select className={FIELD} value={agentUserId} onChange={(e) => setAgentUserId(e.target.value)}>
                      <option value="">בלי סוכן</option>
                      {agents.map((a) => (
                        <option key={a.userId} value={a.userId}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
                <div className="grid gap-1">
                  <span className="text-[12px] font-semibold text-[#6b6458]">שפת מסמכים</span>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="שפת מסמכים">
                    {[
                      ["", "לפי חו״ל / ארץ"],
                      ["he", "עברית"],
                      ["en", "English"],
                    ].map(([v, label]) => (
                      <button key={v} type="button" role="radio" aria-checked={docLang === v} className={`${PILL} ${docLang === v ? PILL_ON : PILL_OFF}`} onClick={() => setDocLang(v!)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-[14px] font-medium">
                <input type="checkbox" className="h-5 w-5 accent-[#111]" checked={foreign} onChange={(e) => setForeign(e.target.checked)} />
                לקוח חו״ל — בלי מע״מ, מטבע ו־Incoterms, HS CODE חובה
              </label>
              {foreign ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className={LABEL}>
                    מטבע
                    <select className={FIELD} value={currency} onChange={(e) => setCurrency(e.target.value)}>
                      {CURRENCIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label className={LABEL}>
                    Incoterms
                    <select className={FIELD} value={incoterms} onChange={(e) => setIncoterms(e.target.value)}>
                      {INCOTERMS.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label className={LABEL}>
                    HS CODE
                    <input className={FIELD} dir="ltr" value={hsCode} onChange={(e) => setHsCode(e.target.value)} />
                  </label>
                </div>
              ) : null}
            </div>
          </section>

          <section className={CARD} aria-label={t("cship.title")}>
            <h2 className="mb-3 text-[18px] font-bold">{t("cship.title")}</h2>
            <CustomerShipTabs places={places} onChange={setPlaces} />
          </section>

          <Note text={error} />
          {editId && hasRole(profile, "admin") ? <CustomerRemove customerId={editId} onDone={() => void navigate({ to: "/customers" })} /> : null}
          <div className="flex justify-end pb-6">
            <button type="button" disabled={busy || !loaded} className="h-11 rounded-2xl bg-[#111] px-6 text-[16px] font-semibold text-white disabled:opacity-50" onClick={() => void save()}>
              {busy ? "שומר…" : back ? "שמירה וחזרה" : "שמירת הלקוח"}
            </button>
          </div>
        </div>
      </div>
    </Shell>
  );
}
