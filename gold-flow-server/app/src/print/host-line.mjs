// The line between the core and the C# host for a driver print (stage 9). The module writes the page document into the cache
// (content-addressed, app/src/cache-store.mjs), and only its sha256 and the queue name travel: the host reads the file from its own
// data folder, checks it against its name and prints it (host/src/Printing/DriverPrint.cs). Nothing else can be asked this way.
//   module → core (IPC):   { t: "print", id, queue, sha256, copies }
//   core → host (stdout):  {"t":"print","module":"print","id":…,"queue":…,"sha256":…,"copies":n}
//   host → core (stdin):   {"t":"print-result","module":"print","id":…,"ok":true|false,"error":"…"}
//   core → module (IPC):   { t: "print-result", id, ok, error }
import { MAX_COPIES, driverQueue } from "./plan.mjs";

const ID = /^[A-Za-z0-9-]{1,80}$/;
const SHA = /^[0-9a-f]{64}$/;

/** the stdout line for the host, or null when the request is not one the host would take */
export function printLine(module, msg) {
  if (!msg || typeof msg !== "object") return null;
  const id = String(msg.id ?? "");
  const sha256 = String(msg.sha256 ?? "");
  const queue = driverQueue(`win:${msg.queue ?? ""}`);
  const copies = Number(msg.copies);
  if (!ID.test(id) || !SHA.test(sha256) || !queue || !Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) return null;
  return JSON.stringify({ t: "print", module, id, queue, sha256, copies });
}
