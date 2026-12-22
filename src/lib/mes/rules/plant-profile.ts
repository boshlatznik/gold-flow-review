/**
 * The plant's identity on its documents (migration 0351, table plant_profile; CTO 9.12.2026, self-setup SaaS).
 *
 * Every document (delivery note, Packing List, quote, C.O.C, order confirmation, pallet sign, tech sheet, Hashavshevet print) takes its
 * plant's name, tax id, address, phone, mail, website, logo and footer from here — never from a constant. A field that is empty prints
 * nothing (the line or the image is left out); it is never filled in with another plant's details.
 *
 * `lines` is the exact text of one document line, for a plant whose documents always had a wording of their own (the reference plant: the
 * quote's address line, the sign's address, phone numbers in international form). Without it the line is composed from the fields
 * (`docLine`). Saving a changed field on the settings screen drops the plant's `lines`, so the documents follow the new field.
 *
 * Pure: no database, no React. Server: plant-profile.server.ts. Screen: components/plant-profile-settings.tsx.
 */
import { waMobile } from "@/lib/mes/rules/wa-sign";

/** What a document may print. No mail recipients here: this goes to the browser and to public pages */
export type PlantDocProfile = {
  nameHe: string;
  nameEn: string;
  shortHe: string;
  shortEn: string;
  taxId: string;
  addressHe: string;
  addressEn: string;
  phone: string;
  fax: string;
  email: string;
  website: string;
  /** the big logo (pallet sign, tech sheet) */
  logoUrl: string;
  /** the small mark at the head of a letter (delivery note, quote, C.O.C, order) */
  markUrl: string;
  /** the band at the foot of the quote */
  bannerUrl: string;
  /** the company signature over the line, Hebrew note / English Packing List */
  signatureUrl: string;
  signatureEnUrl: string;
  footerHe: string;
  footerEn: string;
  termsHe: string;
  termsEn: string;
  lines: Partial<Record<DocLineKey, string>>;
};

/** Mail recipients by purpose (server only) */
export const RECIPIENT_PURPOSES = ["materials", "meals_month"] as const;
export type RecipientPurpose = (typeof RECIPIENT_PURPOSES)[number];

/**
 * The plant's emergency WhatsApp (the owner 13.12.2026: "מקום אוניברסלי ... עם מספר חירום - זה יתפקד לכל המודולים להתראות"): Israeli mobiles as
 * 9725XXXXXXXX, kept in `recipients` under this key (no migration). Every module's alert to the owner reads it first
 * (lib/mes/emergency-contact.server.ts). Server only, like the mail recipients.
 */
export const ALERT_WA = "alerts_whatsapp" as const;

export type PlantProfile = PlantDocProfile & { recipients: Partial<Record<RecipientPurpose | typeof ALERT_WA, string[]>> };

/** an Israeli mobile in any common form (+972-54…, 054-…, 00972…) → 9725XXXXXXXX; anything else → null */
export function alertMobile(input: unknown): string | null {
  return waMobile(String(input ?? "").trim().replace(/@c\.us$/, ""));
}

/** the emergency numbers as typed (comma separated, or a list) → valid mobiles only, at most 3. `bad` = what was typed and is not one */
export function cleanAlertPhones(v: unknown): { phones: string[]; bad: string[] } {
  const raw = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[,;\n]+/) : [];
  const phones: string[] = [];
  const bad: string[] = [];
  for (const one of raw) {
    if (!one.trim()) continue;
    const m = alertMobile(one);
    if (!m) bad.push(one.trim().slice(0, 30));
    else if (!phones.includes(m)) phones.push(m);
  }
  return { phones: phones.slice(0, 3), bad };
}

export const DOC_LINE_KEYS = [
  "delivery.name",
  "mark.alt",
  "packing.contact",
  "sign.address_he",
  "sign.address_en",
  "sign.contact_en",
  "quote.address",
  "quote.web",
  "order.address_en",
] as const;
export type DocLineKey = (typeof DOC_LINE_KEYS)[number];

export const TEXT_FIELDS = [
  "nameHe",
  "nameEn",
  "shortHe",
  "shortEn",
  "taxId",
  "addressHe",
  "addressEn",
  "phone",
  "fax",
  "email",
  "website",
  "footerHe",
  "footerEn",
  "termsHe",
  "termsEn",
] as const;
export const IMAGE_FIELDS = ["logoUrl", "markUrl", "bannerUrl", "signatureUrl", "signatureEnUrl"] as const;
export type TextField = (typeof TEXT_FIELDS)[number];
export type ImageField = (typeof IMAGE_FIELDS)[number];

/** Long text (footer, terms) may be several lines; the rest is one line */
const MAX: Record<TextField, number> = {
  nameHe: 120,
  nameEn: 120,
  shortHe: 60,
  shortEn: 60,
  taxId: 30,
  addressHe: 200,
  addressEn: 200,
  phone: 40,
  fax: 40,
  email: 120,
  website: 120,
  footerHe: 300,
  footerEn: 300,
  termsHe: 2000,
  termsEn: 2000,
};
const MULTI_LINE = new Set<TextField>(["termsHe", "termsEn"]);

export function emptyDocProfile(): PlantDocProfile {
  return {
    nameHe: "",
    nameEn: "",
    shortHe: "",
    shortEn: "",
    taxId: "",
    addressHe: "",
    addressEn: "",
    phone: "",
    fax: "",
    email: "",
    website: "",
    logoUrl: "",
    markUrl: "",
    bannerUrl: "",
    signatureUrl: "",
    signatureEnUrl: "",
    footerHe: "",
    footerEn: "",
    termsHe: "",
    termsEn: "",
    lines: {},
  };
}

export function emptyProfile(): PlantProfile {
  return { ...emptyDocProfile(), recipients: {} };
}

const join = (parts: (string | false | undefined)[], sep: string) => parts.filter((p): p is string => Boolean(p)).join(sep);

/** One document line: the plant's own wording when it has one, else composed from the fields. "" = nothing to print */
export function docLine(p: PlantDocProfile, key: DocLineKey): string {
  const own = p.lines[key];
  if (typeof own === "string" && own) return own;
  switch (key) {
    case "delivery.name":
      return p.nameHe;
    case "mark.alt":
      return p.shortEn || p.nameEn;
    case "packing.contact":
      return join([p.email && `E-mail: ${p.email}`, p.website && `http://${p.website.replace(/^https?:\/\//, "")}`, p.phone && `Tel: ${p.phone}`, p.fax && `Fax: ${p.fax}`], "  *  ");
    case "sign.address_he":
      return p.addressHe;
    case "sign.address_en":
      return p.addressEn;
    case "sign.contact_en":
      return join([p.phone && `Tel ${p.phone}`, p.fax && `Fax ${p.fax}`, p.email, p.website], " · ");
    case "quote.address":
      return join([p.addressHe, p.phone && `טל. ${p.phone}`, p.fax && `פקס: ${p.fax}`], ", ");
    case "quote.web":
      return p.website;
    case "order.address_en":
      return join([p.addressEn, p.phone], " · ");
  }
}

/** "טל׳ <phone> · פקס <fax>" */
export function phonesHe(p: PlantDocProfile): string {
  return join([p.phone && `טל׳ ${p.phone}`, p.fax && `פקס ${p.fax}`], " · ");
}

/** "office@… · www.…" */
export function webLine(p: PlantDocProfile): string {
  return join([p.email, p.website], " · ");
}

/** The pallet sign's contact line in Hebrew: phones, mail, website */
export function signContactHe(p: PlantDocProfile): string {
  return join([phonesHe(p), webLine(p)], " · ");
}

/** "www.… | e.mail: office@…" (the quote's foot, the Hashavshevet print) */
export function quoteWebLine(p: PlantDocProfile): string {
  const web = docLine(p, "quote.web");
  return join([web, p.email && `e.mail: ${p.email}`], " | ");
}

/** The plant's name in running Hebrew text ("בשם …"); the short name, else the legal name */
export function shortNameHe(p: PlantDocProfile): string {
  return p.shortHe || p.nameHe;
}
export function shortNameEn(p: PlantDocProfile): string {
  return p.shortEn || p.nameEn;
}

/** The plant's names in a note's mail (rules/note-mail.ts): "מ<short>" / "from <short>" in the subject, the legal name under the signature */
export type MailBrand = { shortHe: string; shortEn: string; nameHe: string; nameEn: string };
export function mailBrandOf(p: PlantDocProfile): MailBrand {
  return { shortHe: shortNameHe(p), shortEn: shortNameEn(p), nameHe: docLine(p, "delivery.name"), nameEn: p.nameEn };
}
export const NO_BRAND: MailBrand = { shortHe: "", shortEn: "", nameHe: "", nameEn: "" };

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** A list of addresses from what was typed (commas, semicolons, spaces, new lines). Invalid ones are dropped; at most 20 */
export function cleanRecipients(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\s,;]+/) : [];
  const out: string[] = [];
  for (const one of raw) {
    const mail = one.trim().toLowerCase();
    if (mail && EMAIL.test(mail) && !out.includes(mail)) out.push(mail);
  }
  return out.slice(0, 20);
}

function cleanText(v: unknown, field: TextField): string {
  if (typeof v !== "string") return "";
  const s = MULTI_LINE.has(field) ? v.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : v.replace(/\s+/g, " ");
  return s.trim().slice(0, MAX[field]);
}

/** An image the screen may keep: a path under /brand/, a Blob ref of this plant, or an image data URL (saved to Blob on the server) */
export function cleanImage(v: unknown, plantId: string): string {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (/^\/brand\/[\w.-]+\.(png|jpe?g|svg|webp)$/i.test(s)) return s;
  if (plantId && s.startsWith(`blob:plants/${plantId}/profile/`) && !s.includes("..")) return s;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) && s.length <= 1_500_000) return s;
  return "";
}

/** What the screen sent → a clean profile. Unknown fields are ignored; `lines` only through `keepLines` (never from the browser) */
export function cleanProfileInput(input: unknown, plantId: string, keep: { lines: PlantDocProfile["lines"] }): PlantProfile {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const p = emptyProfile();
  for (const f of TEXT_FIELDS) p[f] = cleanText(o[f], f);
  for (const f of IMAGE_FIELDS) p[f] = cleanImage(o[f], plantId);
  const rec = typeof o.recipients === "object" && o.recipients !== null ? (o.recipients as Record<string, unknown>) : {};
  for (const k of RECIPIENT_PURPOSES) {
    const list = cleanRecipients(rec[k]);
    if (list.length) p.recipients[k] = list;
  }
  const wa = cleanAlertPhones(rec[ALERT_WA]).phones;
  if (wa.length) p.recipients[ALERT_WA] = wa;
  p.lines = { ...keep.lines };
  return p;
}

/** Did a field the documents print change? Then the plant's own wording (`lines`) no longer fits and is dropped */
export function printedChanged(before: PlantDocProfile, after: PlantDocProfile): boolean {
  return TEXT_FIELDS.some((f) => before[f] !== after[f]);
}

/** The row → the profile. Anything missing reads as "" */
export function profileFromRow(r: Record<string, unknown> | undefined): PlantProfile {
  const p = emptyProfile();
  if (!r) return p;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  p.nameHe = s("name_he");
  p.nameEn = s("name_en");
  p.shortHe = s("short_he");
  p.shortEn = s("short_en");
  p.taxId = s("tax_id");
  p.addressHe = s("address_he");
  p.addressEn = s("address_en");
  p.phone = s("phone");
  p.fax = s("fax");
  p.email = s("email");
  p.website = s("website");
  p.logoUrl = s("logo_url");
  p.markUrl = s("mark_url");
  p.bannerUrl = s("banner_url");
  p.signatureUrl = s("signature_url");
  p.signatureEnUrl = s("signature_en_url");
  p.footerHe = s("footer_he");
  p.footerEn = s("footer_en");
  p.termsHe = s("terms_he");
  p.termsEn = s("terms_en");
  const lines = typeof r.lines === "string" ? safeJson(r.lines) : r.lines;
  if (lines && typeof lines === "object") {
    for (const k of DOC_LINE_KEYS) {
      const v = (lines as Record<string, unknown>)[k];
      if (typeof v === "string" && v) p.lines[k] = v;
    }
  }
  const rec = typeof r.recipients === "string" ? safeJson(r.recipients) : r.recipients;
  if (rec && typeof rec === "object") {
    for (const k of RECIPIENT_PURPOSES) {
      const list = cleanRecipients((rec as Record<string, unknown>)[k]);
      if (list.length) p.recipients[k] = list;
    }
    const wa = cleanAlertPhones((rec as Record<string, unknown>)[ALERT_WA]).phones;
    if (wa.length) p.recipients[ALERT_WA] = wa;
  }
  return p;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The part a document may print (no recipients) */
export function docProfileOf(p: PlantProfile): PlantDocProfile {
  const { recipients: _r, ...doc } = p;
  void _r;
  return doc;
}
