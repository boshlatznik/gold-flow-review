// /workspace ו־/tmp של השרת מופנים לתיקייה מקומית. אפשר להפיל את תור ההדפסה כדי לבדוק printError.
import * as real from "node:fs/promises";
import path from "node:path";

const state = (globalThis.__netiv ??= { userId: "", spoolFail: false, qlFail: false, log: false });
const root = path.resolve("_test/.out");
const map = (p) => (typeof p === "string" && /^\/(workspace|tmp)\b/.test(p) ? path.join(root, p) : p);

export async function mkdir(p, o) {
  return real.mkdir(map(p), o);
}
export async function writeFile(p, d, e) {
  if (state.spoolFail && String(p).includes("spool")) throw new Error("print queue down (בדיקה)");
  await real.mkdir(path.dirname(map(p)), { recursive: true });
  return real.writeFile(map(p), d, e);
}
export async function readFile(p) {
  return real.readFile(map(p));
}
export async function unlink(p) {
  return real.unlink(map(p));
}
