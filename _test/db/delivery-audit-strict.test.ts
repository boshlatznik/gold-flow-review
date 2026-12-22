import assert from "node:assert/strict";
import test from "node:test";
import type { Sql } from "@/lib/db";
import { logUserAction } from "@/lib/mes/delivery-actions.server";

const member = { plantId: "test-plant", userId: "test-user", displayName: "QA" };
const failingAudit = (() => {
  throw new Error("audit insert failed");
}) as unknown as Sql;

test("strict weekly planning audit propagates insert failure for transaction rollback", async () => {
  await assert.rejects(
    logUserAction(failingAudit, member, "planJob", { orderId: "test-order" }, [], { strict: true }),
    /audit insert failed/,
  );
});

test("existing best-effort audit callers remain backward compatible", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.doesNotReject(logUserAction(failingAudit, member, "legacyAction", {}));
  } finally {
    console.warn = warn;
  }
});
