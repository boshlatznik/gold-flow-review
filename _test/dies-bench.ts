// מדידה (לא בבדיקות הקבועות): כמה זמן לוקח מחסן המבלטים בנפח דומה לאתר החי
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
const must = <T,>(r: { ok: boolean; data?: T; error?: string }) => { if (!r.ok) throw new Error(r.error); return r.data as T; };
const uid = `bench-${crypto.randomUUID().slice(0, 8)}`;
await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
asUser(uid);
const p = must<{ plantId: string }>(await api.bootstrap({ plantName: "מפעל מדידה" }) as never);
const { id: orderId } = must<{ id: string }>(await api.createOrder({ jobNo: "900001", orderNo: "PO-1", customer: "לקוח", itemCode: "IT-1", description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }) as never);
const { id: woId } = must<{ id: string }>(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }) as never);
must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }) as never);
const cols = async (t: string) => ((await raw(`select column_name from information_schema.columns where table_name = $1 order by ordinal_position`, [t])) as { column_name: string }[]).map((c) => c.column_name);
const clone = async (table: string, srcId: string, n: number, set: Record<string, string>) => {
  const list = await cols(table);
  const sel = list.map((c) => (set[c] ? `${set[c]} as "${c}"` : `t."${c}"`)).join(", ");
  await raw(`insert into ${table} (${list.map((c) => `"${c}"`).join(", ")}) select ${sel} from ${table} t, generate_series(1, ${n}) g where t.id = $1`, [srcId]);
};
const N = Number(process.env.N || 4000);
await clone("orders", orderId, N, { id: `'o-' || g`, job_no: `(800000 + g)::text`, item_code: `'IT-' || (g % 1500)`, center_traits: `json_build_object('die', json_build_object('dot', 'DOT' || (150000 + g % 800)))::text` });
await clone("work_orders", woId, N, { id: `'w-' || g`, order_id: `'o-' || g`, wo_no: `(800000 + g)::text` });
const step = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'die'`, [woId])) as { id: string }[])[0]!.id;
await clone("route_steps", step, N, { id: `'s-' || g`, work_order_id: `'w-' || g` });
await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer, item_code, used_on, qty) select $1, (150000 + g % 900)::text, 'P' || g, 'לקוח', 'IT-' || (g % 1500), date '2024-01-01' + (g % 900), 1000 from generate_series(1, ${N * 4}) g`, [p.plantId]);
console.log(`seeded: ${N} orders/jobs, ${N * 4} old uses`);
for (let i = 0; i < 3; i++) {
  const t0 = performance.now();
  const r = must<{ rows: unknown[] }>(await api.listDies({ q: "", status: "" }) as never);
  console.log(`listDies #${i + 1}: ${Math.round(performance.now() - t0)} ms, ${r.rows.length} dies`);
}
process.exit(0);
