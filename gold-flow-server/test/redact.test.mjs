// The one redaction function (docs/specs/gold-flow-server.md §6): every secret shape we have, fed through it, comes out unreadable;
// the ordinary words around it, and a sha256, stay readable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redact, redactValue } from "../app/src/redact.mjs";

const SECRETS = {
  worker: "gfw_9fK2mQ7xLp0aZ3rT8vB1nC6d",
  hashavshevet: "nhs_live_4Hq8ZpL2mN7xK0aR5tV9",
  printAgent: "npa_Q2w3E4r5T6y7U8i9O0p1",
  server: "gfs_A1b2C3d4E5f6G7h8",
  github: "ghp_abcdEFGH1234ijklMNOP5678qrstUVWX90yz",
  githubPat: "github_pat_11ABCDEFG0abcdefghijklmnop_QRSTUVWXYZ0123456789",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzZXJ2ZXJJZCI6IjEyMyJ9.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  blob: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gunVTLw7onLRnrq0",
  noiseKey: "q7Zp3X9kLmN2vB8cR4tY6wE1uI0oP5aS7dF3gH9jK2lZ8xC4vB6n=",
  qr: "2@Xy7Kq9LmZp3R8tV,Ab12Cd34Ef56Gh78Ij90Kl==,Mn12Op34Qr56St78Uv90Wx==,Yz12Ab34Cd56Ef78",
  pem: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----",
};

test("every secret shape is removed from a log line", () => {
  for (const [kind, secret] of Object.entries(SECRETS)) {
    const out = redact(`before ${secret} after`);
    assert.ok(!out.includes(secret), `${kind}: ${out}`);
    // not even a long piece of it survives
    for (let i = 0; i + 12 <= secret.length; i += 6) {
      const piece = secret.slice(i, i + 12);
      if (/^[a-z_]+$/.test(piece)) continue;
      assert.ok(!out.includes(piece), `${kind}: "${piece}" leaked in ${out}`);
    }
    assert.match(out, /^before .*redacted.* after$/s, kind);
  }
});

test("headers, key=value and JSON fields that name a secret are redacted, whatever their value looks like", () => {
  assert.equal(redact("Authorization: Bearer abc.def-123456"), "Authorization: Bearer [redacted]");
  assert.equal(redact("authorization=Basic dXNlcjpwYXNz"), "authorization=Basic [redacted]");
  assert.equal(redact("login password=hunter2 ok"), "login password=[redacted] ok");
  assert.equal(redact("sql pwd: 'Gold#2026'"), "sql pwd: [redacted]");
  assert.equal(redact('{"apiKey":"short","name":"GOLD-SERVER"}'), '{"apiKey":"[redacted]","name":"GOLD-SERVER"}');
  assert.equal(redact('{"session_key": "x\\"y"}'), '{"session_key": "[redacted]"}');
});

test("ordinary text, Hebrew, paths and a sha256 stay readable", () => {
  const plain = "whatsapp WA_CONNECTED מחובר ל־WhatsApp C:\\Program Files\\GOLD FLOW Server sha256=";
  assert.equal(redact(plain), plain);
  const sha = "16ae5d0fe45b7ef91b8a3b39c1d4a4a640a8ea21f73c87eb42134446b03a556f";
  assert.equal(redact(`file core.mjs ${sha}`), `file core.mjs ${sha}`);
});

test("redactValue: fields named like a secret are replaced, every other string is redacted, and the input is not changed", () => {
  const input = { workerId: "gold-server", token: "anything", qr: "2@abc", nested: { note: `key ${SECRETS.worker}`, list: [SECRETS.jwt] }, empty: "" };
  const out = redactValue(input);
  assert.deepEqual(out, { workerId: "gold-server", token: "[redacted]", qr: "[redacted]", nested: { note: "key gfw_[redacted]", list: ["[redacted-jwt]"] }, empty: "" });
  assert.equal(input.token, "anything");
});
