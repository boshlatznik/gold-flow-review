/** Brother QL-800: תווית 120×62 מ״מ על גליל רציף 62 מ״מ. השרת בונה קובץ רסטר לתור המדפסת (scripts/ql800.py). */
import { spawn } from "node:child_process";
import { qrRows } from "@/lib/mes/box-qr";

export type QlBox = {
  code: string;
  woNo: string;
  qty: number;
  itemCode: string;
  description: string;
  customer: string;
  orderNo: string;
  boxNo: number;
  boxCount: number;
  date: string;
  printedAt?: string;
  operator?: string;
  center?: string;
  qr?: string;
};

export async function renderQl800(boxes: QlBox[], outFile: string): Promise<void> {
  const payload = JSON.stringify({
    out: outFile,
    boxes: boxes.map((box) => ({
      code: box.code,
      woNo: box.woNo,
      qty: String(box.qty),
      itemCode: box.itemCode,
      description: box.description,
      customer: box.customer,
      orderNo: box.orderNo,
      boxNo: String(box.boxNo),
      boxCount: String(box.boxCount),
      date: box.date,
      printedAt: box.printedAt ?? "",
      operator: box.operator ?? "",
      center: box.center ?? "",
      // המטריצה מוכנה מכאן, כדי שהסקריפט לא יצטרך ספריית QR
      qrRows: box.qr ? qrRows(box.qr) : [],
    })),
  });
  await new Promise<void>((resolve, reject) => {
    // בשרת של גרוק: python3 מתוך /workspace. במחשב מקומי: התיקייה של הפרויקט, ו־PYTHON אם הוגדר.
    const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    const child = spawn(python, ["scripts/ql800.py"], { cwd: process.cwd() });
    let error = "";
    // תהליך תקוע לא יתפוס את הבקשה לנצח
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("יצירת המדבקה לקחה יותר מדי זמן"));
    }, 20_000);
    child.stderr.on("data", (chunk: unknown) => {
      error += String(chunk);
    });
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(error || "המדפסת QL-800 לא קיבלה את המדבקה"));
    });
    child.stdin.end(Buffer.from(payload, "utf8"));
  });
}
