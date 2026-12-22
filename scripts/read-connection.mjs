/**
 * Which connection a read-only script uses: DATABASE_URL_READONLY (a Neon role with SELECT only, docs/ops/neon-readonly-role.md) when it is set,
 * else today's DATABASE_URL. Blank / whitespace counts as not set. The value is returned to the caller and never printed here.
 * @param {Record<string, string | undefined>} env
 * @returns {{ url: string, source: "readonly" | "fallback" | "none" }}
 */
export function readConnection(env) {
  const ro = (env.DATABASE_URL_READONLY ?? "").trim();
  if (ro) return { url: ro, source: "readonly" };
  const fb = (env.DATABASE_URL ?? "").trim();
  if (fb) return { url: fb, source: "fallback" };
  return { url: "", source: "none" };
}
