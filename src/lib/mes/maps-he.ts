/** כתובת באנגלית במסך הפתיחה מתורגמת לשם הרשמי בגוגל מפות בעברית. */
import { execFile } from "node:child_process";
import type { PulledOrder } from "@/lib/mes/po-read";

const LATIN = /[A-Za-z]/;
const JUNK = /דקות|שעות|ביקור|בעלים|פתוח|נגיש|ויקי|מדיניות|תמונה|מועדפ|נסיעה|דירוג|שיתוף|עריכה|סימון|כניסה|הוספ|תביעת|ייסגר|יום |מחוז|לבנט|שעון|מחלף|אוטובוס/;

export type HebrewPlace = { name: string; address: string; city: string; line: string };

function splitPlace(line: string): HebrewPlace {
  const parts = line.split(",").map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (parts.length >= 3) return { name: parts[0] ?? "", address: parts.slice(1, -1).join(", "), city: parts.at(-1) ?? "", line };
  if (parts.length === 2) return { name: "", address: parts[0] ?? "", city: parts[1] ?? "", line };
  return { name: "", address: parts[0] ?? "", city: "", line };
}

function mapsText(url: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "curl",
      [
        "-sS",
        "-L",
        "--globoff",
        "--max-time",
        "12",
        "-A",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "-H",
        "Accept-Language: he-IL,he;q=0.9",
        url,
      ],
      { maxBuffer: 2_000_000, timeout: 14000 },
      (error, stdout) => resolve(error ? "" : stdout),
    );
  });
}

export async function hebrewPlace(raw: string): Promise<HebrewPlace | null> {
  const query = raw.replace(/\bISRAEL\b/gi, "").replace(/\d{5,7}/g, "").replace(/\s+/g, " ").trim();
  if (!LATIN.test(query) || query.length < 3) return null;
  try {
    const page = await mapsText(`https://www.google.com/maps/search/${encodeURIComponent(query)}?hl=iw&gl=il`);
    const encodedAmp = "&" + "amp;";
    const marker = page.indexOf("/search?tbm=map");
    const end = page.indexOf('"', marker);
    if (marker < 0 || end < 0) return null;
    const path = page.slice(marker, end).split(encodedAmp).join("&");
    const payload = await mapsText(`https://www.google.com${path}`);
    const candidates = [...payload.matchAll(/"([^"\\]{3,90})"/g)]
      .map((match) => match[1] ?? "")
      .filter((line, index, all) => all.indexOf(line) === index)
      .filter((line) => /[\u0590-\u05FF]/.test(line) && line.includes(",") && !JUNK.test(line) && !LATIN.test(line));
    candidates.sort((a, b) => b.split(",").length - a.split(",").length || b.length - a.length);
    const best = candidates[0];
    return best ? splitPlace(best) : null;
  } catch {
    return null;
  }
}

export async function hebrewAddresses(pulled: PulledOrder): Promise<PulledOrder> {
  let next = pulled;
  const notes: string[] = [];
  const shipQuery = [pulled.shipToName, pulled.shipToAddress, pulled.shipToCity].filter(Boolean).join(", ");
  if (LATIN.test(shipQuery)) {
    const place = await hebrewPlace(shipQuery);
    if (place) {
      next = {
        ...next,
        shipToName: place.name || (LATIN.test(next.shipToName) ? "" : next.shipToName),
        shipToAddress: place.address || next.shipToAddress,
        shipToCity: place.city || next.shipToCity,
      };
      notes.push(`אספקה לפי גוגל מפות: ${place.line}`);
    }
  }
  const office = [next.address, next.city].filter(Boolean).join(", ");
  if (LATIN.test(office)) {
    const place = await hebrewPlace(office);
    if (place) {
      next = { ...next, address: place.address || next.address, city: place.city || next.city };
      notes.push(`כתובת לפי גוגל מפות: ${place.line}`);
    }
  }
  if (!notes.length) return next;
  return { ...next, registryNote: [next.registryNote, ...notes].filter(Boolean).join(" · ") };
}
