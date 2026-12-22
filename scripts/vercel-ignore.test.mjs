// scripts/vercel-ignore.sh (spec 02): exit 0 skips the Vercel build, exit 1 builds. Real git repos in a temp directory.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const SCRIPT = resolve(import.meta.dirname, "vercel-ignore.sh");

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.email=t@t.test", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).trim();
}

/** repo with a base commit, then one commit changing `files`; returns what the script answers with the base as the last deployed SHA */
function answer(files, { prev = "base" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vercel-ignore-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    for (const f of ["src/a.ts", "docs/x.md", "README.md"]) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "base\n");
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), `changed ${Math.random()}\n`);
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "change");
    const env = { ...process.env };
    delete env.VERCEL_GIT_PREVIOUS_SHA;
    if (prev === "base") env.VERCEL_GIT_PREVIOUS_SHA = base;
    else if (prev === "head") env.VERCEL_GIT_PREVIOUS_SHA = git(dir, "rev-parse", "HEAD");
    else if (prev) env.VERCEL_GIT_PREVIOUS_SHA = prev;
    return spawnSync("bash", [SCRIPT], { cwd: dir, env, encoding: "utf8" }).status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a change to docs, tests, skills, workflows, markdown or android only skips the build", () => {
  assert.equal(answer(["docs/x.md"]), 0);
  assert.equal(answer(["docs/new/deep/plan.txt"]), 0);
  assert.equal(answer(["_test/db/a.test.ts"]), 0);
  assert.equal(answer(["README.md"]), 0, "markdown at the top");
  assert.equal(answer(["src/notes/readme.md"]), 0, "markdown under src");
  assert.equal(answer(["scripts/guide/notes.md"]), 0, "markdown under scripts");
  assert.equal(answer([".claude/skills/gold-flow/SKILL.md", ".claude/settings.json"]), 0);
  assert.equal(answer([".github/workflows/ci.yml"]), 0);
  assert.equal(answer(["android/app/Main.java"]), 0);
  assert.equal(answer(["docs/x.md", "_test/e2e/a.mjs", "קרא-אותי.txt"]), 0, "several kinds together");
});

test("anything that can reach the site builds", () => {
  assert.equal(answer(["src/a.ts"]), 1);
  assert.equal(answer(["docs/x.md", "src/a.ts"]), 1, "docs together with code");
  assert.equal(answer(["public/print-agent/netiv-print-agent.ps1"]), 1, "agent scripts are served from public/");
  assert.equal(answer(["public/guide/readme.md"]), 1, "public is served, Markdown included");
  assert.equal(answer(["migrations/0999_x.sql"]), 1);
  assert.equal(answer(["scripts/migrate.mjs"]), 1);
  assert.equal(answer(["package.json"]), 1);
  assert.equal(answer(["vercel.json"]), 1);
});

test("no previous deployment, or one this clone cannot see, builds", () => {
  assert.equal(answer(["docs/x.md"], { prev: "" }), 1);
  assert.equal(answer(["docs/x.md"], { prev: "0123456789abcdef0123456789abcdef01234567" }), 1);
});

test("a redeploy of the commit already deployed builds: it is how a new environment variable reaches the site", () => {
  assert.equal(answer(["docs/x.md"], { prev: "head" }), 1);
  assert.equal(answer(["src/a.ts"], { prev: "head" }), 1);
});
