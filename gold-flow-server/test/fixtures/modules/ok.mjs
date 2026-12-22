// a healthy module: reports at start, then every 50 ms; it echoes its settings and argv so the test can see how they arrived
process.send?.({ t: "state", state: { state: "running", settings: JSON.parse(process.env.GF_SETTINGS || "{}"), argv: process.argv.slice(2), hostVar: process.env.GF_HOST_ONLY ?? null } });
setInterval(() => process.send?.({ t: "state", state: { state: "running", at: Date.now() } }), 50);
process.on("SIGTERM", () => process.exit(0));
