// The cache module (docs/specs/gold-flow-server.md §5, stage 10): it owns the content-addressed store under <data>\cache and keeps it
// inside its share of the cap (default 10 GB; 1 GB on a printing-only or supplier computer, which keep no main data). The other
// modules (print, files, offline) put into the same store through app/src/cache-store.mjs; this module is what makes sure the store
// exists, is pruned (least recently used first) and is reported. It calls nothing outside the machine and holds no secret.
//
//   settings.cache = { gb: 10, dataDir?, capGb? }
import { join } from "node:path";
import { onStop, reportState, settings } from "../module-runtime.mjs";
import { createCache } from "../cache-store.mjs";
import { GIB, storageRoot } from "../storage.mjs";

const s = settings();
const root = storageRoot(s);

if (!root.dir) {
  reportState({ state: "error", why: "no data folder: the setup has not chosen one for this computer" });
  const idle = setInterval(() => {}, 1 << 30);
  onStop(() => clearInterval(idle));
} else {
  const mainData = root.roles.includes("main");
  const gb = Number(s.gb);
  const shareGb = Number.isFinite(gb) && gb > 0 ? gb : mainData ? 10 : 1;
  const maxBytes = Math.min(Math.round(shareGb * GIB), root.capBytes);
  const cache = createCache({ dir: join(root.dir, "cache"), maxBytes });
  const report = () => {
    const st = cache.stats();
    reportState({ state: "running", mode: "live", files: st.items, bytes: st.bytes, capBytes: maxBytes });
  };
  try {
    cache.prune();
    report();
  } catch (e) {
    reportState({ state: "error", why: e instanceof Error ? e.message : String(e) });
  }
  const timer = setInterval(() => {
    try {
      cache.prune();
      report();
    } catch (e) {
      reportState({ state: "error", why: e instanceof Error ? e.message : String(e) });
    }
  }, Math.max(1000, Number(s.everyMs) || 3600_000));
  onStop(() => clearInterval(timer));
}
