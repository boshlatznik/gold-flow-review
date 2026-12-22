// הורדת GOLD FLOW Server מהמסך הראשון (הבעלים 2.12.2026: "שים את התוכנה להורדה שתהיה באתר, בכניסה לאתר, במקום שניתן לראות").
// הוכחות: הקובץ רק ליד מניפסט של שחרור שהאתר רשם (חנות השחרורים, https, server-releases/<v>/); השחרור החדש ביותר שלא הושהה
// ושיש לידו חבילה (שחרור בלי חבילה מדולג, לא כפתור מת); בלי שחרור — null והכרטיס אומר זאת; רק בעלים ואדמיניסטרציה;
// פקודת האמון שמה את התעודה ב־TrustedPeople של המחשב (לא Root), מתיקיית ההורדות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readFileSync } from "node:fs";
import { downloads } from "@/lib/mes/downloads.server";
import { serverDownload } from "@/lib/mes/gold-server.server";
import { DRIVER_SITE, DRIVER_VERSION_URL, INSTALL_GUIDE, SERVER_GUIDE, WHATS_NEW, newsMatches, readDriverVersion } from "@/lib/mes/rules/downloads";
import { HASH_COMMAND, INSTALL_COMMAND, INSTALLER_CER, SETUP_COMMAND, INSTALLER_MSIX, TRUST_COMMAND, installerUrls } from "@/lib/mes/rules/gold-server-release";
import { canOpen } from "@/lib/mes/rules/roles";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { readRelease } from "@/lib/mes/rules/tablet";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";

const STORE = "https://abc123.public.blob.vercel-storage.com";
const manifest = (v: string) => `${STORE}/server-releases/${v}/manifest.json`;

async function release(version: string, hoursAgo: number, o: { paused?: boolean; url?: string } = {}) {
  await raw(`insert into server_releases (version, urgency, manifest_url, manifest_sha256, published_at, paused) values ($1, 'normal', $2, $3, now() - make_interval(hours => $4), $5)`, [
    version,
    o.url ?? manifest(version),
    "a".repeat(64),
    hoursAgo,
    o.paused ?? false,
  ]);
}

test("the installer is beside a manifest the site would record, and nowhere else", () => {
  assert.deepEqual(installerUrls(manifest("0.5.0"), "0.5.0"), {
    msix: `${STORE}/server-releases/0.5.0/${INSTALLER_MSIX}`,
    cer: `${STORE}/server-releases/0.5.0/${INSTALLER_CER}`,
    classic: `${STORE}/server-releases/0.5.0/GoldFlowServer-classic.zip`,
  });
  assert.equal(installerUrls(manifest("0.5.0"), "0.6.0"), null, "another version's folder");
  assert.equal(installerUrls("https://evil.example/server-releases/0.5.0/manifest.json", "0.5.0"), null, "not the release store");
  assert.equal(installerUrls(manifest("0.5.0").replace("https:", "http:"), "0.5.0"), null, "not https");
  assert.equal(installerUrls(`${manifest("0.5.0")}?x=1`, "0.5.0"), null, "a query");
  assert.equal(installerUrls(null, "0.5.0"), null);
});

test("the trust command puts the certificate in this computer's TrustedPeople, never in Root", () => {
  assert.match(TRUST_COMMAND, /^Import-Certificate -FilePath "\$env:USERPROFILE\\Downloads\\GoldFlowServer\.cer" -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople$/);
  assert.doesNotMatch(TRUST_COMMAND, /Root|CurrentUser/);
});

test("the card offers the newest release that is not paused and has its package; else nothing", async () => {
  const sql = await getSql();
  await raw(`delete from server_releases`);
  const asked: string[] = [];
  const there = (files: string[]) => async (url: string) => {
    asked.push(url);
    return files.includes(url);
  };
  assert.equal(await serverDownload(sql, there([]), 1), null, "no release at all");

  await release("0.5.0", 48);
  assert.equal(await serverDownload(sql, there([]), 2), null, "a release with no package beside it: no dead button");

  const p50 = installerUrls(manifest("0.5.0"), "0.5.0")!.msix;
  await release("0.6.0", 2);
  assert.deepEqual(await serverDownload(sql, there([p50]), 3), {
    version: "0.5.0",
    msixUrl: p50,
    cerUrl: installerUrls(manifest("0.5.0"), "0.5.0")!.cer,
    classicUrl: null,
  }, "the newest WITH a package (no zip for Windows Server 2019 beside it: no zip button)");
  const z50 = installerUrls(manifest("0.5.0"), "0.5.0")!.classic;
  assert.equal((await serverDownload(sql, there([p50, z50]), 3))?.classicUrl, z50, "the zip beside it is offered");

  const p60 = installerUrls(manifest("0.6.0"), "0.6.0")!.msix;
  assert.equal((await serverDownload(sql, there([p50, p60]), 4))?.version, "0.6.0", "the newest");

  await raw(`update server_releases set paused = true where version = '0.6.0'`);
  assert.equal((await serverDownload(sql, there([p50, p60]), 5))?.version, "0.5.0", "a paused release (rolled back somewhere) is not offered");

  await release("0.7.0", 1, { url: "https://evil.example/server-releases/0.7.0/manifest.json" });
  asked.length = 0;
  assert.equal((await serverDownload(sql, there([p50, p60]), 6))?.version, "0.5.0");
  assert.ok(!asked.some((u) => u.includes("evil.example")), "a URL off the release store is never even asked");
  await raw(`delete from server_releases`);
});

test("the downloads page: the owner and the administration manager only, on screen and in the server", async () => {
  await raw(`delete from server_releases`);
  const owner = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const boot = await api.bootstrap({ plantName: "מפעל הורדות" });
  assert.ok(boot.ok);
  const plantId = (boot as { ok: true; data: { plantId: string } }).data.plantId;
  const person = async (role: "operator" | "manager", roles: string) => {
    const id = `dl-${role}-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'x', $2, true)`, [id, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'x', $3, $4)`, [id, plantId, role, roles]);
    return id;
  };
  for (const [who, ok] of [
    [await person("operator", ""), false],
    [await person("manager", "sales"), false],
    [await person("manager", "production"), false],
    [await person("manager", "admin"), true],
    [owner, true],
  ] as const) {
    asUser(who);
    const res = await api.getDownloads();
    assert.equal(res.ok, ok, who);
    if (res.ok) assert.equal(res.data.server, null, "nothing released yet: the card says so");
  }
});

test("/downloads opens for the owner and admin only, also on a phone", () => {
  const who = (roles: string[], role: "manager" | "operator" = "manager") => ({ role, roles, modules: [], modulesOff: [] }) as never;
  assert.equal(canOpen(who(["owner"]), "/downloads"), true);
  assert.equal(canOpen(who(["admin"]), "/downloads"), true);
  for (const r of [["sales"], ["production"], ["prepress"], ["print"]]) assert.equal(canOpen(who(r), "/downloads"), false, r.join());
  assert.equal(canOpen(who([], "operator"), "/downloads"), false, "a worker");
  assert.equal(phoneScreen("/downloads"), true);
});

test("the driver app: its download site, and its version only from a sound version.json", () => {
  assert.equal(DRIVER_SITE, "https://gold-flow-driver-site.vercel.app/");
  assert.equal(DRIVER_VERSION_URL, "https://gold-flow-driver-site.vercel.app/version.json");
  assert.equal(readDriverVersion({ versionCode: 16, versionName: "1.0.16", sha256: "x" }), "1.0.16");
  for (const bad of [null, [], {}, { versionCode: 0, versionName: "1.0.0" }, { versionCode: 3, versionName: "<b>1</b>" }, { versionCode: 3, versionName: 3 }]) assert.equal(readDriverVersion(bad), null, JSON.stringify(bad));
});

test("a driver site that does not answer is 'version not known', never an error; its answer is passed on", async () => {
  const sql = await getSql();
  await raw(`delete from server_releases`);
  let asked = 0;
  const driver = async () => {
    asked++;
    return null;
  };
  assert.deepEqual(await downloads(sql, { driver, serverThere: async () => false }), { server: null, driverVersion: null });
  assert.equal(asked, 1);
  assert.deepEqual(await downloads(sql, { driver: async () => "1.0.17", serverThere: async () => false }), { server: null, driverVersion: "1.0.17" });
});

test("'what's new' is kept with each app's version: a new tablet or server version without its notes fails here", () => {
  const tablet = readRelease(JSON.parse(readFileSync("public/tablet/version.json", "utf8")));
  assert.ok(tablet, "the tablet's version.json");
  assert.equal(WHATS_NEW.tablet.version, tablet.versionName, "public/tablet/version.json changed: update WHATS_NEW.tablet (rules/downloads.ts)");
  const server = JSON.parse(readFileSync("gold-flow-server/version.json", "utf8")).version;
  assert.equal(WHATS_NEW.server.version, server, "gold-flow-server/version.json changed: update WHATS_NEW.server (rules/downloads.ts)");
  assert.equal(newsMatches("driver", WHATS_NEW.driver.version), true);
  assert.equal(newsMatches("driver", "9.9.9"), false, "another live version: the page says which version the notes are for");
  assert.equal(newsMatches("driver", null), false);
  for (const app of Object.values(WHATS_NEW)) for (const k of app.keys) assert.ok((he as unknown as Record<string, string>)[k], `${k} in he.ts`);
});

test("the picture guide (no Google Play, the owner 2.12.2026): 4–5 steps up to Play Protect's 'install anyway', every text in he and en, and the note that updates come without the warning", () => {
  assert.ok(INSTALL_GUIDE.length >= 4 && INSTALL_GUIDE.length <= 5, `${INSTALL_GUIDE.length} steps`);
  const books = { he: he as unknown as Record<string, string>, en: (en as unknown as { ui: Record<string, string> }).ui };
  for (const step of INSTALL_GUIDE)
    for (const key of [step.caption, ...Object.values(step.mock)]) for (const [name, book] of Object.entries(books)) assert.ok(book[key], `${key} in ${name}.ts`);
  assert.match(books.he[INSTALL_GUIDE.at(-1)!.mock.tap!]!, /התקנה בכל זאת/, "the last step is Play Protect's 'install anyway'");
  assert.ok(INSTALL_GUIDE.some((s) => s.mock.toggle && /אישור ממקור זה/.test(books.he[s.mock.toggle]!)), "'install unknown apps' for Chrome");
  for (const k of ["dlg.afterDriver", "dlg.afterTablet"]) assert.match(books.he[k]!, /בלי האזהרה/, k);
  assert.match(books.he["dlg.drawn"]!, /לא צילומי מסך/, "drawn, not real phone captures");
});

test("the Windows install guide (spec §8, the owner 7.12 'פשוט מפעילים למרות אזהרה'): download, SHA-256, trust the .cer once, SmartScreen 'Run anyway', setup; every text in he, en, th, hi; never says to turn Smart App Control off", () => {
  const books = {
    he: he as unknown as Record<string, string>,
    en: (en as unknown as { ui: Record<string, string> }).ui,
    th: (th as unknown as { ui: Record<string, string> }).ui,
    hi: (hi as unknown as { ui: Record<string, string> }).ui,
  };
  assert.equal(SERVER_GUIDE.length, 6);
  const keys = [...SERVER_GUIDE.flatMap((s) => [s.caption, ...Object.values(s.mock)]), "sgd.title", "sgd.drawn", "sgd.after"];
  for (const key of keys) for (const [name, book] of Object.entries(books)) assert.ok(book[key], `${key} in ${name}`);
  const he6 = SERVER_GUIDE.map((s) => books.he[s.caption]!);
  assert.match(he6[1]!, /SHA-256/, "how to check the hash");
  assert.match(he6[2]!, /Enter/, "the certificate command, once per computer");
  assert.match(books.he[SERVER_GUIDE[3]!.mock.tap!]!, /הפעל בכל זאת/, "SmartScreen: Run anyway");
  assert.match(books.en[SERVER_GUIDE[3]!.mock.tap!]!, /Run anyway/);
  assert.match(he6[5]!, /תפקידים/);
  assert.match(he6[5]!, /קוד הצימוד/);
  assert.match(books.he["sgd.drawn"]!, /לא צילומי מסך/, "drawn, not real captures");
  assert.match(books.he["sgd.after"]!, /לא מכבים/, "Smart App Control stays on");
  assert.match(books.en["sgd.after"]!, /do not turn it off/);
  assert.match(HASH_COMMAND, /Get-FileHash .*GoldFlowServer\.msix.* -Algorithm SHA256/);
  assert.match(TRUST_COMMAND, /TrustedPeople/);
  assert.doesNotMatch(TRUST_COMMAND, /Root/);
});

test("the page wires the Windows guide into the server entry, reusing the one InstallGuide component with a window frame", () => {
  const page = readFileSync("src/components/downloads.tsx", "utf8");
  assert.match(page, /<InstallGuide app="server" \/>/);
  const guide = readFileSync("src/components/install-guide.tsx", "utf8");
  assert.match(guide, /frame=\{server \? "window" : "phone"\}/);
  assert.equal((guide.match(/function \w*Mock\b/g) ?? []).length, 1, "one drawn-picture component for phone and window");
});

test("one copy-paste block installs on every Windows, Windows Server too (the owner 13.12: \"הקובץ לא נפתח, אין הוראות\"): it wraps, never scrolls sideways", () => {
  assert.equal(INSTALL_COMMAND, 'Add-AppxPackage -Path "$env:USERPROFILE\\Downloads\\GoldFlowServer.msix"');
  assert.equal(SETUP_COMMAND, `${TRUST_COMMAND}\n${INSTALL_COMMAND}`);
  const page = readFileSync("src/components/downloads.tsx", "utf8");
  assert.match(page, /<Code text=\{SETUP_COMMAND\} testId="server-setup-command" \/>/, "the copy button copies both lines");
  assert.match(page, /whitespace-pre-wrap break-all[^"]*" dir="ltr" data-testid=\{testId\}/);
  const step = readFileSync("src/components/setup/server-step.tsx", "utf8");
  assert.match(step, /<Command text=\{SETUP_COMMAND\} \/>/);
  for (const f of [page, step]) assert.doesNotMatch(f, /overflow-x-auto whitespace-nowrap/, "no sideways scroll");
  const books = {
    he: he as unknown as Record<string, string>,
    en: (en as unknown as { ui: Record<string, string> }).ui,
    th: (th as unknown as { ui: Record<string, string> }).ui,
    hi: (hi as unknown as { ui: Record<string, string> }).ui,
  };
  for (const [name, book] of Object.entries(books)) {
    assert.match(book["srvdl.step2"] ?? "", /PowerShell/, `srvdl.step2 in ${name}`);
    assert.match(book["srvdl.step2"] ?? "", /Windows Server/, `srvdl.step2 in ${name}`);
    assert.match(book["sgd.s5"] ?? "", /Add-AppxPackage/, `sgd.s5 in ${name}`);
  }
});

test("Windows Server 2019 (the owner 13.12, MAIN SERVER 0x80073CFD): the zip and its two lines, on /downloads and in the /start server step", async () => {
  const { readFileSync } = await import("node:fs");
  const { CLASSIC_COMMAND } = await import("@/lib/mes/rules/gold-server-release");
  assert.equal(installerUrls(manifest("0.5.0"), "0.5.0")!.classic, manifest("0.5.0").replace("manifest.json", "GoldFlowServer-classic.zip"));
  assert.equal(
    CLASSIC_COMMAND,
    'Expand-Archive "$env:USERPROFILE\\Downloads\\GoldFlowServer-classic.zip" "$env:TEMP\\GoldFlowServer" -Force\n' +
      'powershell -ExecutionPolicy Bypass -File "$env:TEMP\\GoldFlowServer\\install.ps1"',
  );
  const dls = readFileSync("src/components/downloads.tsx", "utf8");
  assert.match(dls, /dl\.classicUrl \?/);
  assert.match(dls, /<Code text=\{CLASSIC_COMMAND\} testId="server-classic-command" \/>/);
  const step = readFileSync("src/components/setup/server-step.tsx", "utf8");
  assert.match(step, /<Command text=\{CLASSIC_COMMAND\} \/>/);
  for (const lang of ["he", "en", "th", "hi"] as const) {
    const book = (await import(`@/lib/i18n/${lang}`)) as Record<string, unknown>;
    const flat = JSON.stringify(book);
    for (const k of ["srvdl.w19.title", "srvdl.w19.body", "srvdl.w19.download"]) assert.ok(flat.includes(`"${k}"`), `${k} in ${lang}`);
    assert.ok(flat.includes("0x80073CFD"), `${lang} names the error the owner saw`);
  }
});

test("one line for every Windows (the owner 14.12: \"קובץ אוניברסלי ... ופקודה אחת\"); since 0.24.1 always the Windows service (the owner 15.12: one install type)", async () => {
  const { readFileSync } = await import("node:fs");
  const { installLine, installScript, MSIX_MIN_BUILD, NET48_URL } = await import("@/lib/mes/rules/server-install-script");
  assert.equal(installLine("https://gold-mes.vercel.app/"), "irm https://gold-mes.vercel.app/api/public/install-server | iex");
  const urls = installerUrls(manifest("0.5.0"), "0.5.0")!;
  const sc = installScript({ version: "0.5.0", msixUrl: urls.msix, cerUrl: urls.cer, classicUrl: urls.classic });
  assert.equal(MSIX_MIN_BUILD, 19041, "a packaged service needs Windows 10 2004");
  assert.ok(sc.includes(`$zipUrl = '${urls.classic}'`) && !sc.includes(urls.msix), "the zip only");
  // the owner 15.12 "כן, התקנה אחת בכל השרתים": never the MSIX package any more; install.ps1 moves a package install to the service
  assert.doesNotMatch(sc, /Add-AppxPackage/);
  assert.doesNotMatch(sc, /TrustedPeople/);
  assert.ok(sc.includes(NET48_URL) && /Release -lt 528040/.test(sc), ".NET 4.8 first on Server 2019 (ships 4.7.2)");
  assert.match(sc, /-ExecutionPolicy Bypass -File \(Join-Path \$out 'install\.ps1'\)/);
  assert.match(sc, /IsInRole\(\[Security\.Principal\.WindowsBuiltInRole\]::Administrator\)/);
  assert.doesNotMatch(sc, /\$version: /, "PowerShell reads \"$version:\" as a scoped variable: ${version}: instead");
  assert.doesNotMatch(sc.replace(/https:\/\/gold-mes\.vercel\.app\/downloads/g, ""), /https?:\/\/(?!go\.microsoft\.com|abc123\.public\.blob)/, "downloads only from the release store and Microsoft");
  // every error says what is wrong and what to do (QA 14.12): no bare download, a refused package falls back to the Windows service
  assert.equal((sc.match(/Invoke-WebRequest/g) ?? []).length, 1, "one download helper, with its own message");
  assert.match(sc, /catch \{ Say "ההורדה נכשלה/);
  assert.match(sc, /Restart-Computer/);
  assert.match(installScript({ version: "0.5.0", msixUrl: urls.msix, cerUrl: urls.cer, classicUrl: null }, "https://plant.example"), /https:\/\/plant\.example\/downloads/, "no zip: where to go instead");
  assert.match(installScript(null), /No GOLD FLOW Server version is published yet/);
  const route = readFileSync("src/routes/api/public/install-server.ts", "utf8");
  assert.match(route, /createFileRoute\("\/api\/public\/install-server"\)/);
  assert.match(route, /charset=utf-8/, "Windows PowerShell reads the Hebrew lines");
  for (const f of ["src/components/downloads.tsx", "src/components/setup/server-step.tsx"]) assert.match(readFileSync(f, "utf8"), /installLine\(origin\)/, `${f} shows the one line`);
});
