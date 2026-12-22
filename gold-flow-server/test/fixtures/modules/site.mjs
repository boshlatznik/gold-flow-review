// a module that calls the site with the computer's token, as the WhatsApp module will: it reports what the site answered
import { onSiteToken, reportState, siteFetch } from "../../../app/src/module-runtime.mjs";
reportState({ state: "waiting-token" });
onSiteToken(async () => {
  try {
    const r = await siteFetch("/api/meals-relay/status", { method: "POST", body: "{}" });
    reportState({ state: "running", status: r.status, said: (await r.json()).auth });
  } catch (e) {
    reportState({ state: "failed", error: String(e?.message ?? e) });
  }
});
setInterval(() => {}, 1000);
process.on("SIGTERM", () => process.exit(0));
