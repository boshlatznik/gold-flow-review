// Loader for scripts/db-timeout.test.mjs: `pg` is the fake, "@/…" is src/, and @vercel/functions' pool hook is a no-op.
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import path from "node:path";
const root = process.cwd();
export async function resolve(spec, ctx, next) {
  if (spec === "pg") return { url: pathToFileURL(path.join(root, "scripts/fixtures/fake-pg.mjs")).href, shortCircuit: true };
  if (spec === "@vercel/functions") return { url: "data:text/javascript,export const attachDatabasePool = () => {};", shortCircuit: true };
  if (spec.startsWith("@/")) {
    for (const ext of [".ts", ".tsx", ""]) {
      const f = path.join(root, "src", spec.slice(2)) + ext;
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
  }
  return next(spec, ctx);
}
