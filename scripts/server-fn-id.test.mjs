import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { serverFnId } from "./server-fn-id.mjs";

test("the id is file.function.hash and keeps only URL-safe characters", () => {
  const id = serverFnId({ filename: "/vercel/path0/src/lib/mes/api/hash-query.ts", functionName: "hashReport_createServerFn_handler" });
  assert.match(id, /^hash-query\.hashReport\.[0-9a-f]{6}$/);
  assert.match(serverFnId({ filename: "src/lib/mes/foo.server.ts", functionName: "a b$c" }), /^foo\.a_b_c\.[0-9a-f]{6}$/);
  assert.match(serverFnId({ filename: "src\\modules\\purchasing\\api.ts", functionName: "purchaseToday" }), /^api\.purchaseToday\.[0-9a-f]{6}$/, "windows paths");
});

test("the hash is of the path from src/, so it is the same on every machine; the same name in two files gets two ids", () => {
  const a = serverFnId({ filename: "/vercel/path0/src/lib/mes/api/mail.ts", functionName: "list" });
  const b = serverFnId({ filename: "C:\\work\\app\\src\\lib\\mes\\api\\mail.ts", functionName: "list" });
  assert.equal(a, b);
  assert.notEqual(serverFnId({ filename: "src/modules/purchasing/api.ts", functionName: "list" }), serverFnId({ filename: "src/modules/meals/api.ts", functionName: "list" }));
});

test("every server function in src has a unique id", () => {
  const ids = new Map();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) {
        for (const m of readFileSync(path, "utf8").matchAll(/(?:export\s+)?const\s+(\w+)\s*=\s*createServerFn\b/g)) {
          const id = serverFnId({ filename: path.replace(/\\/g, "/"), functionName: `${m[1]}_createServerFn_handler` });
          assert.ok(!ids.has(id), `${id} is used by ${ids.get(id)} and ${path}`);
          ids.set(id, path);
        }
      }
    }
  };
  walk("src");
  assert.ok(ids.size > 500, `found ${ids.size} server functions`);
});
