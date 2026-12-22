/**
 * "פרטי המפעל במסמכים" (CTO 9.12.2026, self-setup SaaS): the plant's identity on its documents and who gets which mail.
 * • plantProfileGet — owner and admin: the plant's row (plant_profile, migration 0351), images both as stored and for display.
 * • plantProfileSave — owner and admin: writes the plant's own row only. A new image (data URL) goes to the plant's private Blob.
 *   A changed printed field drops the plant's exact document wording (`lines`), so its documents follow the new field.
 * Rules: rules/plant-profile.ts. Loader: plant-profile.server.ts. Screen: components/plant-profile-settings.tsx.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { ALERT_WA, cleanAlertPhones, cleanProfileInput, IMAGE_FIELDS, printedChanged, type ImageField, type PlantProfile } from "@/lib/mes/rules/plant-profile";
import { MesError, requireMember, requireRole, settle, type Member, type Result } from "./core";

export type PlantProfileView = {
  /** as stored: what the screen sends back for an image it did not change */
  profile: PlantProfile;
  /** the images to show on the screen (a Blob ref → /api/files/…) */
  view: Record<ImageField, string>;
  /** the plant prints some lines in a wording of its own (the reference plant); a changed field replaces them */
  ownLines: number;
};

async function readView(plantId: string): Promise<PlantProfileView> {
  const sql = await getSql();
  const { loadPlantProfile } = await import("@/lib/mes/plant-profile.server");
  const { viewUrl } = await import("@/lib/mes/files/blob.server");
  const profile = await loadPlantProfile(sql, plantId);
  const view = Object.fromEntries(IMAGE_FIELDS.map((f) => [f, viewUrl(profile[f])])) as Record<ImageField, string>;
  return { profile, view, ownLines: Object.keys(profile.lines).length };
}

function canEdit(member: Member) {
  requireRole(member, "admin");
}

export const plantProfileGet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PlantProfileView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      canEdit(member);
      return readView(member.plantId);
    });
  });

export const plantProfileSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => input)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PlantProfileView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      canEdit(member);
      const sql = await getSql();
      const { loadPlantProfile } = await import("@/lib/mes/plant-profile.server");
      const before = await loadPlantProfile(sql, member.plantId);
      const rec = (data as { recipients?: Record<string, unknown> } | null)?.recipients;
      const typed = cleanAlertPhones(rec?.[ALERT_WA]);
      if (typed.bad.length) throw new MesError(`מספר וואטסאפ לחירום לא תקין: ${typed.bad.join(", ")} (נייד ישראלי, למשל 054-1234567)`);
      const next = cleanProfileInput(data, member.plantId, { lines: before.lines });
      if (printedChanged(before, next)) next.lines = {};
      const { saveDataUrl } = await import("@/lib/mes/files/blob.server");
      for (const f of IMAGE_FIELDS) if (next[f].startsWith("data:")) next[f] = await saveDataUrl(member.plantId, "profile", next[f]);
      await sql`
        insert into plant_profile (
          plant_id, name_he, name_en, short_he, short_en, tax_id, address_he, address_en, phone, fax, email, website,
          logo_url, mark_url, banner_url, signature_url, signature_en_url, footer_he, footer_en, terms_he, terms_en,
          lines, recipients, updated_by, updated_at
        ) values (
          ${member.plantId}, ${next.nameHe}, ${next.nameEn}, ${next.shortHe}, ${next.shortEn}, ${next.taxId}, ${next.addressHe}, ${next.addressEn},
          ${next.phone}, ${next.fax}, ${next.email}, ${next.website}, ${next.logoUrl}, ${next.markUrl}, ${next.bannerUrl}, ${next.signatureUrl},
          ${next.signatureEnUrl}, ${next.footerHe}, ${next.footerEn}, ${next.termsHe}, ${next.termsEn},
          ${JSON.stringify(next.lines)}::jsonb, ${JSON.stringify(next.recipients)}::jsonb, ${member.displayName}, now()
        )
        on conflict (plant_id) do update set
          name_he = excluded.name_he, name_en = excluded.name_en, short_he = excluded.short_he, short_en = excluded.short_en,
          tax_id = excluded.tax_id, address_he = excluded.address_he, address_en = excluded.address_en, phone = excluded.phone, fax = excluded.fax,
          email = excluded.email, website = excluded.website, logo_url = excluded.logo_url, mark_url = excluded.mark_url,
          banner_url = excluded.banner_url, signature_url = excluded.signature_url, signature_en_url = excluded.signature_en_url,
          footer_he = excluded.footer_he, footer_en = excluded.footer_en, terms_he = excluded.terms_he, terms_en = excluded.terms_en,
          lines = excluded.lines, recipients = excluded.recipients, updated_by = excluded.updated_by, updated_at = now()
        where plant_profile.plant_id = ${member.plantId}
      `;
      try {
        const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
        // what changed, without the images' bytes or the recipients' addresses
        const shown = (p: PlantProfile) => ({ ...Object.fromEntries(IMAGE_FIELDS.map((f) => [f, Boolean(p[f])])), name: p.nameHe, taxId: p.taxId, address: p.addressHe, email: p.email, lines: Object.keys(p.lines).length, recipients: Object.fromEntries(Object.entries(p.recipients).map(([k, v]) => [k, v?.length ?? 0])) });
        await logUserAction(sql, member, "plantProfile", {}, [member.plantId], { before: shown(before), after: shown(next) });
      } catch {
        // the log is a record, never a reason to fail the save
      }
      return readView(member.plantId);
    });
  });
