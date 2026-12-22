// a module that shows a code to scan (as the WhatsApp module will), replaces it once, then clears it as if the phone linked
import { reportQr, reportState } from "../../../app/src/module-runtime.mjs";
reportState({ state: "waiting-scan" });
reportQr("2@fixture-ref-one,noisekeyAAAAAAAA,identityBBBBBBBB,advCCCCCCCC");
setTimeout(() => reportQr("2@fixture-ref-two,noisekeyAAAAAAAA,identityBBBBBBBB,advCCCCCCCC"), 60);
setTimeout(() => { reportQr(null); reportState({ state: "connected" }); }, 120);
setInterval(() => {}, 1000);
process.on("SIGTERM", () => process.exit(0));
