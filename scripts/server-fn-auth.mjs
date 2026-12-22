#!/usr/bin/env node
/**
 * Every server function says how it is authorised (audit 2026-12, PR-9). Nothing at run time forces a `createServerFn` to have a
 * middleware: one without any runs for anybody on the internet. This check reads every `createServerFn(…)` chain in src/ (TypeScript
 * AST, not a regex) and reports:
 *   - a chain with no `.middleware([...])` that is not on PUBLIC_BY_DESIGN (file + exported name + why), and
 *   - a middleware that is not one of KNOWN (so a new kind is added here on purpose, with its meaning).
 * The middlewares themselves are in src/lib/auth/middleware.ts. Run by npm test (scripts/server-fn-auth.test.mjs).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ts = createRequire(import.meta.url)("typescript");

/** what each middleware means; any other name fails the check */
export const KNOWN = {
  authMiddleware: "signed-in user (same-site check, requireUserId, trial plants refused)",
  trialAuthMiddleware: "signed-in user, trial plants allowed (opened for trial on purpose)",
  agentLinkMiddleware: "no sign-in: the access code in the link is checked in every action",
  clockAuthMiddleware: "signed-in user, trial plants refused, NOT held by site login from the clock (punch, phone enrolment, \"stay signed in\": the way back in)",
  profileAuthMiddleware: "signed-in user, trial plants allowed, NOT held by site login from the clock (bootstrap: returns the gate state so the screen can show it)",
  publicMiddleware: "no sign-in on purpose: same-site check and an IP hash for rate limits (the trial plant's front door)",
};

/** server functions with no middleware at all, on purpose: "file#name" → why */
export const PUBLIC_BY_DESIGN = {
  "src/lib/mes/api/sign-link.ts#signLinkView": "signature link: a 48-hex token, hashed, expiring and revocable, is the permission",
  "src/lib/mes/api/sign-link.ts#signLinkDoc": "signature link (same token)",
  "src/lib/mes/api/sign-link.ts#signByLink": "signature link (same token)",
  "src/lib/mes/api/sign-link.ts#reportLinkProblem": "signature link (same token)",
  "src/lib/mes/api/wa-sign.ts#waSignView": "WhatsApp signing link: a 256-bit token, hashed, expiring, revocable, scoped to one customer and signer, rate-limited, is the permission",
  "src/lib/mes/api/wa-sign.ts#waSignDoc": "WhatsApp signing link (same token)",
  "src/lib/mes/api/wa-sign.ts#waSignSubmit": "WhatsApp signing link (same token)",
  "src/lib/mes/api/wa-sign.ts#waSignProblem": "WhatsApp signing link (same token)",
  "src/lib/mes/api/stop-confirm.ts#stopConfirmView": "a customer's stop confirmation link: hashed token with expiry",
  "src/lib/mes/api/stop-confirm.ts#answerStopConfirm": "a customer's stop confirmation link (same token)",
  "src/lib/mes/api/trucks.ts#truckShareView": "a shared truck-location link: hashed token, returns the truck name and last place only",
};

/** every createServerFn chain in a source text: { name, line, middlewares: string[][] } */
export function serverFnsOf(fileName, text) {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "createServerFn") {
      let top = n;
      const middlewares = [];
      while (top.parent && (ts.isPropertyAccessExpression(top.parent) || (ts.isCallExpression(top.parent) && top.parent.expression === top))) {
        top = top.parent;
        if (ts.isCallExpression(top) && ts.isPropertyAccessExpression(top.expression) && top.expression.name.text === "middleware") {
          const arg = top.arguments[0];
          middlewares.push(arg && ts.isArrayLiteralExpression(arg) ? arg.elements.map((e) => e.getText(sf)) : [arg ? arg.getText(sf) : ""]);
        }
      }
      const decl = top.parent && ts.isVariableDeclaration(top.parent) ? top.parent.name.getText(sf) : "(unnamed)";
      out.push({ name: decl, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, middlewares });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** the problems in a set of files: [{ at, why }] */
export function checkServerFns(files, read = (f) => readFileSync(f, "utf8")) {
  const problems = [];
  let count = 0;
  for (const f of files) {
    const text = read(f);
    if (!text.includes("createServerFn")) continue;
    for (const fn of serverFnsOf(f, text)) {
      count += 1;
      const at = `${f}:${fn.line} ${fn.name}`;
      const used = fn.middlewares.flat();
      if (!used.length) {
        if (!PUBLIC_BY_DESIGN[`${f}#${fn.name}`]) problems.push({ at, why: "no middleware: it runs for anyone. Add authMiddleware (or another known one), or list it in PUBLIC_BY_DESIGN with the reason" });
        continue;
      }
      for (const m of used) if (!(m in KNOWN)) problems.push({ at, why: `unknown middleware "${m}": add it to KNOWN in scripts/server-fn-auth.mjs with what it means` });
    }
  }
  return { count, problems };
}

export function siteFiles() {
  return execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { count, problems } = checkServerFns(siteFiles());
  for (const p of problems) console.error(`${p.at}: ${p.why}`);
  console.log(`[server-fn-auth] ${count} server functions, ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
