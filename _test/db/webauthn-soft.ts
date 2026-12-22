// A software WebAuthn authenticator for the tests (attendance passkeys): an ES256 key made here, "none" attestation, the flags the test
// asks for (user present / user verified), a counter the test sets. The CBOR goes through the library's own helper; production code
// never builds CBOR or signatures itself.
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest();

export type SoftKey = { id: Buffer; priv: KeyObject; x: Buffer; y: Buffer };

export function softKey(): SoftKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  return { id: randomBytes(16), priv: privateKey, x: Buffer.from(jwk.x, "base64url"), y: Buffer.from(jwk.y, "base64url") };
}

const flags = (uv: boolean, at: boolean) => 0x01 | (uv ? 0x04 : 0) | (at ? 0x40 : 0);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

export function registration(key: SoftKey, opts: { challenge: string; origin: string; rpID: string; uv?: boolean; counter?: number }) {
  const cose = new Map<number, number | Uint8Array>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, new Uint8Array(key.x)],
    [-3, new Uint8Array(key.y)],
  ]);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(key.id.length);
  const authData = Buffer.concat([sha(opts.rpID), Buffer.from([flags(opts.uv ?? true, true)]), u32(opts.counter ?? 0), Buffer.alloc(16), credLen, key.id, Buffer.from(isoCBOR.encode(cose as never))]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opts.challenge, origin: opts.origin, crossOrigin: false }));
  const attestationObject = isoCBOR.encode(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]) as never);
  return {
    id: b64u(key.id),
    rawId: b64u(key.id),
    type: "public-key" as const,
    response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] },
    clientExtensionResults: {},
    authenticatorAttachment: "platform" as const,
  };
}

export function assertion(key: SoftKey, opts: { challenge: string; origin: string; rpID: string; uv?: boolean; counter: number; id?: Buffer; userHandle?: string }) {
  const authData = Buffer.concat([sha(opts.rpID), Buffer.from([flags(opts.uv ?? true, false)]), u32(opts.counter)]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: opts.challenge, origin: opts.origin, crossOrigin: false }));
  const signature = createSign("SHA256").update(Buffer.concat([authData, sha(clientDataJSON)])).sign(key.priv);
  const id = opts.id ?? key.id;
  return {
    id: b64u(id),
    rawId: b64u(id),
    type: "public-key" as const,
    response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), ...(opts.userHandle ? { userHandle: b64u(Buffer.from(opts.userHandle)) } : {}) },
    clientExtensionResults: {},
    authenticatorAttachment: "platform" as const,
  };
}
