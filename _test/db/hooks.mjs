import { pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";

const root = path.resolve(process.cwd());
const at = (p) => ({ url: pathToFileURL(path.join(root, p)).href, shortCircuit: true });

const MAP = {
  "@tanstack/react-start": "_test/db/fakes.mjs",
  "@/lib/auth/middleware": "_test/db/fakes.mjs",
  "better-auth/crypto": "_test/db/fakes.mjs",
  "@/lib/mes/ql800": "_test/db/fakes.mjs",
  "@/lib/db": "_test/db/fake-db.mjs",
};

export async function resolve(spec, ctx, next) {
  if (MAP[spec]) return at(MAP[spec]);
  if (spec === "node:fs/promises" && ctx.parentURL?.includes("/src/")) return at("_test/db/fake-fs.mjs");
  if (spec.startsWith("@/")) {
    const base = path.join(root, "src", spec.slice(2));
    for (const ext of [".ts", ""]) {
      if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
    }
  }
  if (spec.startsWith("./") && !path.extname(spec) && /\/(src|_stubs)\//.test(ctx.parentURL ?? "")) {
    return next(spec + ".ts", ctx);
  }
  return next(spec, ctx);
}
