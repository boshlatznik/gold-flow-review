/**
 * "תווית לפי בקשת הלקוח" (בעלים 6.11): תבנית לתווית המיכל — בלי שם הלקוח, כותרת ושורות משלו, וברקוד שלו:
 * מספר שהמערכת מציירת, או תמונה שמדביקים. נשמרת ללקוח + מק״ט + פרטים של הפקע (בעלים 16.11), וכל פקע עם אותו מפתח מדפיסה אותה; מפתח אחר — התווית הרגילה.
 * תצוגה מקדימה חיה של התווית, באותו רכיב שמודפס.
 * שתי לשוניות (בעלים 15.11: "השלט המודולרי צריך להיות בתווית לפי בקשת הלקוח. יהיה שתי לשוניות אחת לתווית והשניה לשילוט"):
 * "תווית" — התבנית; "שילוט משטח" — V לכל שדה בשלט, נשמר מיד ללקוח + מק״ט + פרטים (api/special-sign.ts) ועם שלט לדוגמה. העתקה מפקע לא מעבירה אותם למפתח אחר.
 */
import { useEffect, useState, type ClipboardEvent } from "react";
import { BoxLabelSheet } from "@/components/box-label";
import { PalletSignPage } from "@/components/pallet-sign";
import { setSignHide, signPreview, type PalletLabel } from "@/lib/mes/pallet-api";
import { SIGN_FIELDS, type SignField } from "@/lib/mes/rules/pallet-sign";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { labelTemplate, saveLabelTemplate, type BoxSticker, type LabelTemplateView } from "@/lib/mes/box-api";
import { barcodeKindOf, cleanCustomLabel, CUSTOM_LINES, ean13Digits, IMAGE_MAX, type CustomLabel } from "@/lib/mes/rules/custom-label";
import { useT } from "@/lib/i18n";

const EMPTY: CustomLabel = { hideCustomer: true, title: "", lines: [], barcodeSource: "regular", barcode: "", barcodeKind: "auto", barcodeImage: "", showOurs: true, carton: "" };

/** תמונה שהודבקה או נבחרה → PNG או JPEG קטן מספיק לשמירה עם כל מנת מדבקות */
async function imageToData(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    for (const [width, type, quality] of [[900, "image/png", 1], [700, "image/png", 1], [700, "image/jpeg", 0.9], [500, "image/jpeg", 0.85]] as const) {
      const scale = Math.min(1, width / img.naturalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL(type, quality);
      if (data.length <= IMAGE_MAX) return data;
    }
    return "";
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function CustomLabelDialog({ woId, sample, onClose, onSaved }: { woId: string; sample: BoxSticker; onClose: () => void; onSaved: (view: LabelTemplateView, text: string) => void }) {
  const { t, dir, server } = useT();
  const [view, setView] = useState<LabelTemplateView | null>(null);
  const [form, setForm] = useState<CustomLabel>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<"label" | "sign">("label");
  const [sign, setSign] = useState<PalletLabel | null>(null);

  useEffect(() => {
    void signPreview({ data: woId }).then((res) => (res.ok ? setSign(res.data) : undefined));
  }, [woId]);

  async function toggleField(f: SignField, show: boolean) {
    if (!sign) return;
    const hide = show ? sign.hide.filter((h) => h !== f) : [...sign.hide, f];
    setSign({ ...sign, hide });
    const res = await setSignHide({ data: { woId, hide } });
    if (!res.ok) {
      setSign({ ...sign });
      return setNote(server(res.error));
    }
    setNote("");
  }

  useEffect(() => {
    void labelTemplate({ data: woId }).then((res) => {
      if (!res.ok) return setNote(server(res.error));
      setView(res.data);
      // נשמרת ללקוח + מק״ט + פרטים של הפקע (בעלים 16.11). בלי תבנית — נפתח עם התיאור של הפריט
      const start = res.data.template;
      setForm(start ? { ...EMPTY, ...start } : { ...EMPTY, title: sample.description });
    });
  }, [woId]);

  const set = (patch: Partial<CustomLabel>) => setForm((cur) => ({ ...cur, ...patch }));
  const kind = barcodeKindOf(form);
  const barcodeProblem =
    form.barcodeSource === "number" && !form.barcode
      ? t("cl.needNumber")
      : form.barcodeSource === "image" && !form.barcodeImage
        ? t("cl.needImage")
        : form.barcodeSource === "number" ? (form.barcodeKind === "ean13" && !ean13Digits(form.barcode) ? t("cl.eanBad") : /^\d{12,13}$/.test(form.barcode) && kind === "ean13" && !ean13Digits(form.barcode) ? t("cl.eanCheck") : "") : "";
  const clean = cleanCustomLabel(form);
  // התצוגה המקדימה בדיוק כמו שיודפס; בחירה שעוד חסרה (מספר / תמונה) — עם הקוד הרגיל עד שתמולא
  const preview: BoxSticker = { ...sample, custom: clean ?? { ...EMPTY, hideCustomer: false } };
  const existing = view?.template;

  async function takeImage(file: Blob | null | undefined) {
    if (!file || !file.type.startsWith("image/")) return;
    const data = await imageToData(file);
    if (!data) return setNote(t("cl.imageBig"));
    setNote("");
    set({ barcodeImage: data, barcodeSource: "image" });
  }

  function onPaste(e: ClipboardEvent) {
    const item = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"));
    if (!item) return;
    e.preventDefault();
    void takeImage(item.getAsFile());
  }

  async function save(remove = false) {
    if (!remove && !clean) return setNote(t("cl.empty"));
    if (!remove && barcodeProblem) return setNote(barcodeProblem);
    setBusy(true);
    const res = await saveLabelTemplate({ data: { woId, data: remove ? null : clean } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    onSaved(res.data, remove ? t("cl.removed") : t("cl.saved", { who: t("cl.forKey", { customer: res.data.customer, item: res.data.itemCode, details: res.data.details || "—" }) }));
  }

  // בעלים 6.11: "הכל צריך להיראות במסך אחד. נדרשת התאמה גם לטאבלט, וגם לסלולרי" — שורות נמוכות, השדות זה ליד זה,
  // ובמסך רחב התצוגה המקדימה בצד. המדבקה עצמה לא משתנה: רק מוקטנת בתצוגה (zoom)
  const field = "h-11 text-base";
  const chip = (on: boolean) => `flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-2 px-3 text-sm font-bold ${on ? "border-action bg-action/10" : "border-line"}`;
  const seg = (on: boolean) => `grid min-h-11 cursor-pointer place-items-center rounded-lg border-2 px-2 text-center text-sm font-bold leading-tight ${on ? "border-action bg-action/15" : "border-line"}`;
  return (
    <div className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 p-1 sm:p-3" onPaste={onPaste}>
      <section className="grid max-h-full w-full max-w-5xl gap-2.5 overflow-auto rounded-2xl bg-card p-3 sm:p-4" dir={dir} role="dialog" aria-label={t("cl.title")}>
        <header className="flex items-center gap-2">
          <h2 className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 text-xl font-extrabold">
            {t("cl.title")}
            {view ? <span className="truncate text-sm font-semibold text-muted">{view.customer}</span> : null}
          </h2>
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-10 place-items-center rounded-lg text-2xl text-muted hover:bg-paper" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="grid grid-cols-2 gap-2" role="tablist" aria-label={t("cl.title")}>
          {(["label", "sign"] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`min-h-11 rounded-lg border-2 text-base font-bold ${tab === k ? "border-action bg-action/15" : "border-line"}`} onClick={() => setTab(k)}>
              {t(k === "label" ? "cl.tabLabel" : "cl.tabSign")}
            </button>
          ))}
        </div>

        {tab === "sign" ? (
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]" role="tabpanel" aria-label={t("cl.tabSign")}>
            <div className="grid content-start gap-2.5">
              <p className="text-sm font-bold">{t("sg.fields")}</p>
              <div className="flex flex-wrap gap-2">
                {SIGN_FIELDS.map((f) => (
                  <label key={f} className={chip(!sign?.hide.includes(f))}>
                    <input type="checkbox" className="size-5" checked={!sign?.hide.includes(f)} disabled={!sign} onChange={(e) => void toggleField(f, e.target.checked)} />
                    {t(`sg.f.${f}` as "sg.f.customer")}
                  </label>
                ))}
              </div>
              <p className="text-sm font-semibold text-muted">{t("cl.signNote")}</p>
            </div>
            <div className="grid content-start justify-items-center gap-1">
              <p className="text-xs font-semibold text-muted">{t("cl.preview")}</p>
              <div className="max-w-full overflow-hidden rounded-lg border border-line bg-paper p-1.5" translate="no">
                <div className="w-fit shadow-sm [zoom:0.3] sm:[zoom:0.36]">{sign ? <PalletSignPage slip={sign} copy={false} /> : null}</div>
              </div>
            </div>
          </div>
        ) : null}

        <div className={`grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] ${tab === "label" ? "" : "hidden"}`} role="tabpanel" aria-label={t("cl.tabLabel")}>
          <div className="grid content-start gap-2.5">
            <div className="flex flex-wrap gap-2">
              <label className={chip(form.hideCustomer)}>
                <input type="checkbox" className="size-5" checked={form.hideCustomer} onChange={(e) => set({ hideCustomer: e.target.checked })} />
                {t("cl.hideCustomer")}
              </label>
              {/* בעלים 6.11: "סוג הקרטון הוא בחירה מרשימה" — הרשימה של המפעל, ובברירת המחדל מה שרשום בנתוני האריזה */}
              <label className={`${chip(form.carton !== "none")} cursor-default`}>
                {t("cl.carton")}
                <select className="h-9 min-w-0 max-w-44 rounded-md border border-line bg-card px-2 text-sm font-semibold" value={form.carton} onChange={(e) => set({ carton: e.target.value })}>
                  <option value="">{t("cl.cartonFromPack", { carton: sample.carton || t("cl.noCarton") })}</option>
                  {(view?.cartonOptions ?? []).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                  {form.carton && form.carton !== "none" && !(view?.cartonOptions ?? []).includes(form.carton) ? <option value={form.carton}>{form.carton}</option> : null}
                  <option value="none">{t("cl.cartonNone")}</option>
                </select>
              </label>
              <label className={chip(form.showOurs)} title={t("cl.showOurs")}>
                <input type="checkbox" className="size-5" checked={form.showOurs} onChange={(e) => set({ showOurs: e.target.checked })} />
                {t("cl.showOursShort")}
              </label>
            </div>

            <label className="grid gap-1 text-sm font-bold">
              {t("cl.titleField")}
              <TextInput className={`${field} font-bold`} value={form.title} maxLength={60} onChange={(e) => set({ title: e.target.value })} />
            </label>
            <div className="grid gap-2 sm:grid-cols-3">
              {Array.from({ length: CUSTOM_LINES }, (_, i) => (
                <TextInput
                  key={i}
                  className="h-10 text-sm"
                  aria-label={t("cl.line", { n: i + 1 })}
                  placeholder={t("cl.line", { n: i + 1 })}
                  value={form.lines[i] ?? ""}
                  maxLength={80}
                  onChange={(e) => {
                    const lines = [...form.lines];
                    lines[i] = e.target.value;
                    set({ lines });
                  }}
                />
              ))}
            </div>

            {/* בעלים 6.11: "ברקוד ברירת המחדל הוא הברקוד הרגיל של תווית המיכל" */}
            <div className="grid gap-1.5">
              <p className="text-sm font-bold">{t("cl.barcode")}</p>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t("cl.barcode")}>
                {(["regular", "number", "image"] as const).map((s) => (
                  <label key={s} className={seg(form.barcodeSource === s)}>
                    <input type="radio" className="sr-only" checked={form.barcodeSource === s} onChange={() => set({ barcodeSource: s })} />
                    {t(s === "regular" ? "cl.srcRegular" : s === "number" ? "cl.srcNumber" : "cl.srcImage")}
                  </label>
                ))}
              </div>
              {form.barcodeSource === "number" ? (
                <div className="grid gap-1">
                  <div className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2">
                    <TextInput className={field} dir="ltr" aria-label={t("cl.barcodeNo")} placeholder={t("cl.barcodeNo")} value={form.barcode} maxLength={48} autoFocus onChange={(e) => set({ barcode: e.target.value.trim() })} />
                    <select aria-label={t("cl.barcodeKind")} className="h-11 rounded-lg border border-line bg-card px-2 text-sm" value={form.barcodeKind} onChange={(e) => set({ barcodeKind: e.target.value as CustomLabel["barcodeKind"] })}>
                      <option value="auto">{t("cl.kindAuto")}</option>
                      <option value="ean13">EAN-13</option>
                      <option value="code128">Code 128</option>
                    </select>
                  </div>
                  {form.barcode ? <p className="text-xs font-semibold">{barcodeProblem || t("cl.willDraw", { kind: kind === "ean13" ? "EAN-13" : "Code 128", value: kind === "ean13" ? ean13Digits(form.barcode) : form.barcode })}</p> : null}
                </div>
              ) : null}
              {form.barcodeSource === "image" ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border-2 border-dashed border-line p-2">
                  <p className="min-w-0 flex-1 text-xs font-semibold">{t("cl.pasteHint")}</p>
                  <label className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-line bg-card px-3 text-sm font-semibold">
                    {t("cl.chooseImage")}
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void takeImage(e.target.files?.[0])} />
                  </label>
                  {form.barcodeImage ? (
                    <span className="flex items-center gap-2">
                      <img src={form.barcodeImage} alt={t("cl.imageAlt")} className="h-10 max-w-32 object-contain" />
                      <button type="button" className="text-xs font-semibold text-hold-ink" onClick={() => set({ barcodeImage: "" })}>
                        {t("cl.removeImage")}
                      </button>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* הכותרת באותה שורה עם המפתח: שלוש שורות כאן הוציאו את החלון מהמסך בטאבלט 1024×600 (בעלים 6.11: "הכל צריך להיראות במסך אחד") */}
            <div className="grid gap-0.5 rounded-lg border-2 border-line px-3 py-1.5">
              <p className="text-sm">
                <span className="font-bold">{t("cl.scope")}: </span>
                {t("cl.forKey", { customer: view?.customer ?? "", item: view?.itemCode ?? "", details: view?.details || "—" })}
                {existing ? ` · ${t("cl.hasOne")}` : ""}
              </p>
              <p className="text-xs text-muted">{t("cl.forKeyNote")}</p>
            </div>
          </div>

          <div className="grid content-start justify-items-center gap-1">
            <p className="text-xs font-semibold text-muted">{t("cl.preview")}</p>
            <div className="max-w-full overflow-hidden rounded-lg border border-line bg-paper p-1.5" translate="no">
              <div className="w-fit shadow-sm [zoom:0.68] sm:[zoom:0.85] lg:[zoom:0.8] xl:[zoom:0.9]">
                <BoxLabelSheet boxes={[preview]} />
              </div>
            </div>
          </div>
        </div>

        <Note text={note} />
        {tab === "sign" ? (
          <BarButton tone="ghost" onClick={onClose}>
            {t("cl.close")}
          </BarButton>
        ) : null}
        <div className={`grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2 ${tab === "label" ? "" : "hidden"}`}>
          <BarButton disabled={busy || !view} onClick={() => void save()}>
            {t("cl.save")}
          </BarButton>
          {existing ? (
            <BarButton tone="ghost" disabled={busy} onClick={() => void save(true)}>
              {t("cl.remove")}
            </BarButton>
          ) : (
            <BarButton tone="ghost" onClick={onClose}>
              {t("common.cancel")}
            </BarButton>
          )}
        </div>
      </section>
    </div>
  );
}

