// a module that reads through the host, as erp-hashavshevet does (stage 14): it reports the rows or the refusal
import { reportState, sqlQuery } from "../../../app/src/module-runtime.mjs";
reportState({ state: "starting" });
try {
  const rows = await sqlQuery("select NameID as no from AgentWarehouseNames where Sort = @s", { s: 1, name: "x" }, 5000);
  reportState({ state: "running", rows });
} catch (e) {
  reportState({ state: "failed", why: String(e?.message ?? e) });
}
setInterval(() => {}, 1000);
process.on("SIGTERM", () => process.exit(0));
