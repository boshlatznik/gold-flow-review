// The skeleton's one module (stage 1): it proves the chain core → child → state → host pipe, and nothing else. It reads nothing,
// writes nothing and calls nothing outside the machine. Real modules (whatsapp, backup, monitor, …) come in their own stages.
import { onStop, reportState, settings } from "../module-runtime.mjs";

const everyMs = Math.max(1000, Number(settings().everyMs) || 30_000);
let beats = 0;
reportState({ state: "running", beats });
const timer = setInterval(() => reportState({ state: "running", beats: ++beats }), everyMs);
onStop(() => clearInterval(timer));
