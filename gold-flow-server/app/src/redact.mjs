// The one redaction function (docs/specs/gold-flow-server.md §6): never in a log, the status window or a support bundle — tokens,
// keys, the WhatsApp QR, session keys, passwords. Every line the program writes goes through it. test/redact.test.mjs feeds it every
// secret shape we have (gfw_, nhs_, npa_, gfs_, GitHub tokens, JWTs, base64 key blobs, PEM, the QR).

const RULES = [
  // PEM blocks (private keys, certificates with keys)
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, "[redacted-pem]"],
  // our own key prefixes: worker (gfw_), Hashavshevet (nhs_), print agent (npa_), server (gfs_)
  [/\b(gfw|nhs|npa|gfs)_[A-Za-z0-9_-]{6,}/g, "$1_[redacted]"],
  // GitHub tokens (the backup copy's read-only token)
  [/\b(ghp|gho|ghs|ghu|ghr|github_pat)_[A-Za-z0-9_]{10,}/g, "$1_[redacted]"],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[redacted-jwt]"],
  // the WhatsApp linking QR: "2@<ref>,<noise key>,<identity key>,<adv secret>"
  [/\b\d@[A-Za-z0-9+/=_-]{8,}(?:,[A-Za-z0-9+/=_-]{8,})+/g, "[redacted-qr]"],
  // Authorization headers
  [/\b(authorization\s*[:=]\s*)(?:(bearer|basic|token)\s+)?[^\s,;"']+/gi, (_m, head, kind) => `${head}${kind ? `${kind} ` : ""}[redacted]`],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  // "password": "…" in JSON, and password=… in text (also token, secret, api key, key)
  [/("[A-Za-z_-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|session[_-]?key|key)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"[redacted]"'],
  [/\b((?:[A-Za-z]+[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|key))(\s*[=:]\s*)(?!\[redacted)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, "$1$2[redacted]"],
  // base64 key blobs: long, and mixed case with a digit (a sha256 in hex is lower case only, and stays readable)
  [/[A-Za-z0-9+/]{40,}={0,2}/g, (m) => (/[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9+/]/.test(m) ? "[redacted-blob]" : m)],
];

/** a string with every known secret shape replaced */
export function redact(text) {
  let out = String(text);
  for (const [re, to] of RULES) out = out.replace(re, /** @type {any} */ (to));
  return out;
}

const SECRET_KEY = /password|passwd|secret|token|api[_-]?key|private|session|^key$|qr|auth/i;

/** a deep copy with secret-named fields replaced and every string redacted (for state and the support bundle) */
export function redactValue(value, depth = 0) {
  if (depth > 20) return "[redacted-deep]";
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v != null && v !== "" ? "[redacted]" : redactValue(v, depth + 1);
    return out;
  }
  return value;
}
