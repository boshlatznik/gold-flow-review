/**
 * "פרטי המפעל במסמכים" (CTO 9.12.2026, self-setup SaaS; migration 0351 plant_profile): what every document of the plant prints — name,
 * tax id, address, phones, mail, website, logo, signature, footer and terms — and who gets which mail. Owner and admin.
 * • PlantProfileStep — the form with a live preview of a delivery note's head; the /start wizard (#469) mounts it as its step 2
 *   (`onDone` after a save).
 * • PlantProfileSettings — the same in ניהול (tab "identity").
 * After a save the plant is reloaded, so the documents on every open screen print the new details at once.
 */
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { BarButton, Note, TextInput, useReloadPlant } from "@/components/mes-ui";
import { BRAND, DocTitle, FONT, Letterhead, SheetFooter } from "@/components/delivery-docs";
import { plantProfileGet, plantProfileSave, type PlantProfileView } from "@/lib/mes/api";
import { PlantProfileProvider } from "@/lib/mes/plant-profile-context";
import { ALERT_WA, docProfileOf, emptyProfile, IMAGE_FIELDS, RECIPIENT_PURPOSES, type ImageField, type PlantProfile, type RecipientPurpose, type TextField } from "@/lib/mes/rules/plant-profile";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";

const MAX_IMAGE = 1_000_000;

const SECTIONS: { title: MessageKey; fields: TextField[] }[] = [
  { title: "pid.sec.name", fields: ["nameHe", "nameEn", "shortHe", "shortEn", "taxId"] },
  { title: "pid.sec.contact", fields: ["addressHe", "addressEn", "phone", "fax", "email", "website"] },
  { title: "pid.sec.texts", fields: ["footerHe", "footerEn", "termsHe", "termsEn"] },
];
const LTR = new Set<TextField>(["nameEn", "shortEn", "addressEn", "phone", "fax", "email", "website", "taxId", "footerEn", "termsEn"]);
const AREA = new Set<TextField>(["termsHe", "termsEn"]);

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function PlantProfileStep({ onDone }: { onDone?: () => void }) {
  const { t } = useT();
  const reloadPlant = useReloadPlant();
  const [form, setForm] = useState<PlantProfile | null>(null);
  const [view, setView] = useState<Record<ImageField, string>>({ logoUrl: "", markUrl: "", bannerUrl: "", signatureUrl: "", signatureEnUrl: "" });
  const [recipients, setRecipients] = useState<Record<RecipientPurpose, string>>({ materials: "", meals_month: "" });
  const [alertWa, setAlertWa] = useState("");
  const [ownLines, setOwnLines] = useState(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const apply = (v: PlantProfileView) => {
    setForm(v.profile);
    setView(v.view);
    setOwnLines(v.ownLines);
    setRecipients({ materials: (v.profile.recipients.materials ?? []).join(", "), meals_month: (v.profile.recipients.meals_month ?? []).join(", ") });
    setAlertWa((v.profile.recipients[ALERT_WA] ?? []).map((n) => `+${n}`).join(", "));
  };
  useEffect(() => {
    void plantProfileGet().then((res) => (res.ok ? apply(res.data) : setNote(res.error)));
  }, []);

  // the preview prints exactly what the documents will: the form's fields, images as shown on the screen
  const preview = useMemo(() => {
    const p = docProfileOf(form ?? emptyProfile());
    for (const f of IMAGE_FIELDS) p[f] = view[f];
    return p;
  }, [form, view]);

  if (!form) return <p className="text-sm text-muted">{note || t("pid.loading")}</p>;

  const setText = (f: TextField) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [f]: e.target.value, lines: form.lines });
  const pick = (f: ImageField) => async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMAGE || !/^image\/(png|jpeg|webp)$/.test(file.type)) return setNote(t("pid.img.tooBig"));
    const url = await readImage(file);
    setForm({ ...form, [f]: url });
    setView({ ...view, [f]: url });
    setNote("");
  };
  const drop = (f: ImageField) => () => {
    setForm({ ...form, [f]: "" });
    setView({ ...view, [f]: "" });
  };

  async function save() {
    if (!form) return;
    setBusy(true);
    setNote(t("pid.saving"));
    const res = await plantProfileSave({ data: { ...form, recipients: { ...recipients, [ALERT_WA]: alertWa } } });
    setBusy(false);
    if (!res.ok) return setNote(res.error);
    apply(res.data);
    setNote(t("pid.saved"));
    await reloadPlant();
    onDone?.();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="plant-profile">
      <p className="text-sm text-muted">{t("pid.hint")}</p>
      {ownLines ? <Note text={t("pid.ownLines", { n: ownLines })} /> : null}

      <section aria-label={t("pid.preview")} className="flex flex-col gap-2">
        <h3 className="font-bold text-title">{t("pid.preview")}</h3>
        {/* 210mm × 0.55 ≈ 437px: wider than a phone. contain:inline-size keeps it out of the page's width; on a phone it scrolls inside its box */}
        <div className="overflow-x-auto rounded-xl border border-line bg-white [contain:inline-size]">
          <div style={{ zoom: 0.55 }}>
            <PlantProfileProvider value={preview}>
              <div className="relative bg-white px-[15mm] pt-[10mm] text-black" style={{ ...FONT, width: "210mm", height: "92mm", color: BRAND.ink }} dir="rtl" lang="he">
                <Letterhead />
                <DocTitle title={t("pid.previewTitle")} sub={<bdi dir="ltr">M00001/26</bdi>} />
                <SheetFooter />
              </div>
            </PlantProfileProvider>
          </div>
        </div>
      </section>

      {SECTIONS.map((sec) => (
        <section key={sec.title} className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
          <h3 className="font-bold text-title">{t(sec.title)}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {sec.fields.map((f) => (
              <label key={f} className={`flex flex-col gap-1 text-sm ${AREA.has(f) ? "sm:col-span-2" : ""}`}>
                <span className="font-semibold text-ink">{t(`pid.f.${f}` as MessageKey)}</span>
                {AREA.has(f) ? (
                  <textarea
                    value={form[f]}
                    onChange={setText(f)}
                    rows={3}
                    dir={LTR.has(f) ? "ltr" : "rtl"}
                    className="w-full rounded-lg border border-line bg-card px-3 py-2 text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint"
                  />
                ) : (
                  <TextInput value={form[f]} onChange={setText(f)} dir={LTR.has(f) ? "ltr" : "rtl"} name={f} />
                )}
              </label>
            ))}
          </div>
        </section>
      ))}

      <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
        <h3 className="font-bold text-title">{t("pid.sec.images")}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {IMAGE_FIELDS.map((f) => (
            <div key={f} className="flex flex-col gap-1 text-sm">
              <span className="font-semibold text-ink">{t(`pid.img.${f}` as MessageKey)}</span>
              <div className="flex min-h-14 items-center gap-2">
                {view[f] ? <img src={view[f]} alt={t(`pid.img.${f}` as MessageKey)} className="h-12 max-w-[160px] rounded border border-line bg-white object-contain" /> : <span className="text-muted">{t("pid.img.none")}</span>}
                <label className="cursor-pointer rounded-lg border border-line px-3 py-2 font-semibold text-ink">
                  {t("pid.img.pick")}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void pick(f)(e)} />
                </label>
                {view[f] ? (
                  <button type="button" className="rounded-lg px-3 py-2 text-muted underline" onClick={drop(f)}>
                    {t("pid.img.remove")}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
        <h3 className="font-bold text-title">{t("pid.sec.mail")}</h3>
        <p className="text-xs text-muted">{t("pid.r.hint")}</p>
        {RECIPIENT_PURPOSES.map((k) => (
          <label key={k} className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-ink">{t(`pid.r.${k}` as MessageKey)}</span>
            <TextInput value={recipients[k]} onChange={(e) => setRecipients({ ...recipients, [k]: e.target.value })} dir="ltr" name={`recipients-${k}`} />
          </label>
        ))}
      </section>

      <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3" data-testid="pid-alert-wa">
        <h3 className="font-bold text-title">{t("pid.sec.alerts")}</h3>
        <p className="text-xs text-muted">{t("pid.alertWa.hint")}</p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold text-ink">{t("pid.alertWa")}</span>
          <TextInput value={alertWa} onChange={(e) => setAlertWa(e.target.value)} dir="ltr" inputMode="tel" name="alerts-whatsapp" placeholder="+972 54-123-4567" />
        </label>
      </section>

      <Note text={note} />
      <div className="flex justify-end">
        <BarButton disabled={busy} onClick={() => void save()}>
          {t("pid.save")}
        </BarButton>
      </div>
    </div>
  );
}

export function PlantProfileSettings() {
  return <PlantProfileStep />;
}
