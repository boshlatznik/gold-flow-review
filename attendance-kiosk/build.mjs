#!/usr/bin/env node
/**
 * Builds the XP kiosk (GoldFlowKiosk.exe) with Mono's C# compiler against the real .NET Framework 2.0 reference assemblies, so the exe
 * runs on a Windows XP computer that has nothing but .NET 2.0 (the references are the pinned NuGet package below, checked by sha256).
 * C# 2.0 syntax is enforced (-langversion:ISO-2).
 *
 *   node attendance-kiosk/build.mjs                build into attendance-kiosk/obj/ (the exe and the test tool)
 *   node attendance-kiosk/build.mjs --publish      also copy exe, GoldFlowKiosk.exe.config, kiosk.html, example config, a zip of the PC files and
 *                                                  manifest.json (their sha256) to public/attendance-kiosk/
 *
 * Needs `mcs` (apt: mono-mcs), `mono` to run the tool, `unzip`. GF_NET20_REFS=<dir with mscorlib.dll ...> skips the download.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
export const REFS_URL = "https://api.nuget.org/v3-flatcontainer/microsoft.netframework.referenceassemblies.net20/1.0.3/microsoft.netframework.referenceassemblies.net20.1.0.3.nupkg";
export const REFS_SHA256 = "7f74997fec338dde70f5a8c9fd09aa6fe21286731e7b133cc133d644e4e3c5e8";
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export const haveMcs = () => {
  try {
    execFileSync("mcs", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** the directory with the .NET 2.0 reference assemblies (downloaded once, verified by hash) */
export async function net20Refs() {
  if (process.env.GF_NET20_REFS) return process.env.GF_NET20_REFS;
  const dir = join(process.env.GF_KIOSK_CACHE || join(tmpdir(), "gf-kiosk-net20"), REFS_SHA256.slice(0, 12));
  const refs = join(dir, "build/.NETFramework/v2.0");
  if (existsSync(join(refs, "mscorlib.dll"))) return refs;
  mkdirSync(dir, { recursive: true });
  const res = await fetch(REFS_URL);
  if (!res.ok) throw new Error(`reference assemblies: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256(buf) !== REFS_SHA256) throw new Error("reference assemblies: sha256 differs from the pinned one");
  writeFileSync(join(dir, "refs.nupkg"), buf);
  execFileSync("unzip", ["-q", "-o", join(dir, "refs.nupkg"), "build/.NETFramework/v2.0/*", "-d", dir]);
  return refs;
}

const sources = (names) => names.map((n) => join(here, "src", n));

/** compile; returns the paths of the exe and the tool */
export async function build(outDir = join(here, "obj")) {
  const refs = await net20Refs();
  mkdirSync(outDir, { recursive: true });
  const common = ["-noconfig", "-nostdlib", "-langversion:ISO-2", "-warnaserror", "-optimize+", `-r:${refs}/mscorlib.dll`, `-r:${refs}/System.dll`];
  const exe = join(outDir, "GoldFlowKiosk.exe");
  const tool = join(outDir, "KioskTool.exe");
  execFileSync("mcs", [...common, "-target:winexe", `-r:${refs}/System.Drawing.dll`, `-r:${refs}/System.Windows.Forms.dll`, `-out:${exe}`, ...sources(["QrEncoder.cs", "KioskCode.cs", "Program.cs"])], { stdio: "inherit" });
  execFileSync("mcs", [...common, "-target:exe", `-out:${tool}`, ...sources(["QrEncoder.cs", "KioskCode.cs", "KioskTool.cs"])], { stdio: "inherit" });
  return { exe, tool };
}

/**
 * A zip of the files an entrance PC needs, written by hand (stored, no compression, fixed timestamp), so the same inputs always give the
 * same bytes and the manifest can hold its sha256. The exe and its .config travel together in it: without the .config Windows 10 / 11
 * asks for .NET 3.5 instead of running the exe.
 * @param {{ name: string, data: Buffer }[]} files
 */
export function zipStored(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = (46 << 9) | (1 << 5) | 1; // 2026-01-01
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

/** the files that go to an entrance PC, in the zip and next to each other in public/attendance-kiosk/ */
export const ZIP_NAME = "GoldFlowKiosk.zip";

/** one hash over everything the published files are built from, so a stale exe is caught */
export function sourcesHash() {
  const h = createHash("sha256");
  for (const f of [...readdirSync(join(here, "src")).sort().map((n) => join("src", n)), "kiosk.html", "GoldFlowKiosk.exe.config", "kiosk.example.txt"]) {
    h.update(f + "\n");
    h.update(readFileSync(join(here, f)).toString("utf8").replace(/\r\n/g, "\n"));
  }
  return h.digest("hex");
}

export const version = () => JSON.parse(readFileSync(join(here, "version.json"), "utf8")).version;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!haveMcs()) {
    console.error("mcs not found (apt install mono-mcs)");
    process.exit(2);
  }
  const { exe } = await build();
  if (process.argv.includes("--publish")) {
    const out = join(root, "public/attendance-kiosk");
    mkdirSync(out, { recursive: true });
    copyFileSync(exe, join(out, "GoldFlowKiosk.exe"));
    copyFileSync(join(here, "kiosk.html"), join(out, "kiosk.html"));
    copyFileSync(join(here, "GoldFlowKiosk.exe.config"), join(out, "GoldFlowKiosk.exe.config"));
    copyFileSync(join(here, "kiosk.example.txt"), join(out, "kiosk.example.txt"));
    const zip = zipStored(["GoldFlowKiosk.exe", "GoldFlowKiosk.exe.config", "kiosk.example.txt"].map((name) => ({ name, data: readFileSync(join(out, name)) })));
    writeFileSync(join(out, ZIP_NAME), zip);
    const manifest = {
      version: version(),
      exeSha256: sha256(readFileSync(exe)),
      configSha256: sha256(readFileSync(join(here, "GoldFlowKiosk.exe.config"))),
      zipSha256: sha256(zip),
      sourcesSha256: sourcesHash(),
    };
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    console.log(`published ${JSON.stringify(manifest)}`);
  }
}
