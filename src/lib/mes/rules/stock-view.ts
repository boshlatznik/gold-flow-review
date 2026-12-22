/**
 * מחסן סופרמרקט: צורת הנתונים של המסך (שרת ← לקוח). קובץ של טיפוסים בלבד, בלי קוד שרת, כדי שהמסך לא ייבא מקובץ `.server`.
 */
import type { Signal, SignCode } from "@/lib/mes/rules/stock-mode";

export type StockPallet = { woNo: string; place: string; ageDays: number; qty: number; collected: boolean };
export type StockRow = {
  key: string;
  customer: string;
  itemCode: string;
  description: string;
  orders: { id: string; jobNo: string; available: number; surplus: number }[];
  onHand: number;
  pallets: number;
  palletList: StockPallet[];
  locations: { place: string; n: number }[];
  ageDays: number;
  ageBucket: string;
  lastPull: string;
  weeklyRate: number | null;
  cover: number | null;
  openCalloffs: number;
  signal: Signal;
  /** סך העודף בהזמנות השורה (יח׳): מעבר למה שנשאר מהכמות שהוזמנה. 0 = אין */
  surplus: number;
  unitPrice: number | null;
  value: number | null;
  program: { minQty: number; targetQty: number; leadDays: number } | null;
};
export type CalloffRow = { id: string; customer: string; itemCode: string; qty: number; collected: number; shipped: number; needBy: string; customerRef: string; status: string; createdAt: string; docNo: string; /** office / mail / bot / note / scan (בעלים 29.11: משיכה שנרשמה בסריקת מחסנאי) */ source?: string; createdBy?: string };
export type SuggestionRow = { id: string; orderId: string; jobNo: string; customer: string; itemCode: string; description: string; available: number; score: number; codes: SignCode[]; batch: string };
export type StockView = { rows: StockRow[]; calloffs: CalloffRow[]; suggestions: SuggestionRow[]; customers: { customer: string; value: number | null }[]; migrationCount: number };
