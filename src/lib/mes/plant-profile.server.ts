/**
 * The one server loader of the plant's identity (table plant_profile, migration 0351; rules/plant-profile.ts).
 * • loadPlantProfile — the whole row (with mail recipients), for the settings screen and the server's own mail.
 * • loadDocProfile — what documents print, with images ready for the browser (Blob refs → /api/files/… for signed-in screens, or the
 *   image itself as a data URL for a public page that has no session: the signing link, the WhatsApp page, the agent's quote page).
 * • plantRecipients — the addresses of one purpose ("materials", "meals_month"). None set = [], and the caller sends nothing.
 * Every read is by plant_id. A plant with no row reads as empty: its documents print blank, never another plant's details.
 */
import type { Sql } from "@/lib/db";
import { docProfileOf, IMAGE_FIELDS, profileFromRow, type PlantDocProfile, type PlantProfile, type RecipientPurpose } from "@/lib/mes/rules/plant-profile";

export async function loadPlantProfile(sql: Sql, plantId: string): Promise<PlantProfile> {
  if (!plantId) return profileFromRow(undefined);
  const rows = await sql<Record<string, unknown>>`select * from plant_profile where plant_id = ${plantId}`;
  return profileFromRow(rows[0]);
}

/** inline: images as data URLs (a public page; the /api/files route needs a signed-in user of the plant) */
export async function loadDocProfile(sql: Sql, plantId: string, opts: { inline?: boolean } = {}): Promise<PlantDocProfile> {
  const doc = docProfileOf(await loadPlantProfile(sql, plantId));
  const { viewUrl, readStored } = await import("@/lib/mes/files/blob.server");
  for (const f of IMAGE_FIELDS) {
    const ref = doc[f];
    if (!ref.startsWith("blob:")) continue;
    if (opts.inline) {
      const got = await readStored(ref).catch(() => null);
      doc[f] = got ? `data:${got.contentType};base64,${got.bytes.toString("base64")}` : "";
    } else doc[f] = viewUrl(ref);
  }
  return doc;
}

export async function plantRecipients(sql: Sql, plantId: string, purpose: RecipientPurpose): Promise<string[]> {
  return (await loadPlantProfile(sql, plantId)).recipients[purpose] ?? [];
}
