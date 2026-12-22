/**
 * חותמת המפעל ל־C.O.C — הבעלים בלבד (גם בשרת: setPlantStamp requireRole owner). בלי חותמת התעודה מציגה רק את החותם.
 * הגדרות ← המפעל ← "פרטי המפעל במסמכים" (הבעלים 14.12.2026, חלופה A שלב 6): עברה מ"עובדים ומנהלים" ליד הלוגו והחתימה — אותו
 * בעלים רואה אותה, עכשיו במקום של זהות המפעל במסמכים.
 */
import { useEffect, useState } from "react";
import { Stamp } from "lucide-react";
import { BarButton, Note } from "@/components/mes-ui";
import { plantStamp, setPlantStamp } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";

/** תמונת חותמת: מוקטנת לרוחב עד 600px, PNG (שקיפות נשמרת) — קטנה מספיק לשמירה ולדף */
async function stampImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 600 / img.naturalWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PlantStampCard() {
  const { t } = useT();
  const [stamp, setStamp] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    void plantStamp().then((res) => setStamp(res.ok ? res.data : ""));
  }, []);
  async function save(image: string) {
    setBusy(true);
    const res = await setPlantStamp({ data: image });
    setBusy(false);
    if (!res.ok) return setNote(res.error);
    setStamp(image);
    setNote(image ? t("stamp.saved") : t("stamp.removed"));
  }
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("stamp.title")}>
      <div className="flex flex-wrap items-center gap-3">
        <Stamp className="size-5 text-muted" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{t("stamp.title")}</p>
          <p className="text-sm text-muted">{stamp ? t("stamp.on") : t("stamp.off")}</p>
        </div>
        {stamp ? <img src={stamp} alt={t("stamp.title")} className="h-12 max-w-40 object-contain" /> : null}
        <label className={`inline-flex h-11 cursor-pointer items-center rounded-lg border border-line px-3 text-sm font-semibold ${busy ? "pointer-events-none opacity-50" : ""}`}>
          {stamp ? t("stamp.replace") : t("stamp.upload")}
          <input
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            aria-label={t("stamp.image")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void stampImage(file).then(save, () => setNote(t("stamp.unreadable")));
            }}
          />
        </label>
        {stamp ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => void save("")}>
            {t("stamp.remove")}
          </BarButton>
        ) : null}
      </div>
      <Note text={note} />
    </section>
  );
}
