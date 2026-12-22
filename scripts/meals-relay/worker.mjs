#!/usr/bin/env node
/**
 * ה־worker של הוואטסאפ לאוטומציית הארוחות, במחשב הבוטים. הקוד עצמו ב־public/gold-host/whatsapp/worker.mjs (30.11: אותו worker מוגש גם
 * לעותק ההמתנה ב־GOLD-SERVER). שורת ההפעלה של מחשב הבוטים לא משתנה: node scripts/meals-relay/worker.mjs (README).
 */
import { fileURLToPath } from "node:url";
import { start } from "../../public/gold-host/whatsapp/worker.mjs";

export * from "../../public/gold-host/whatsapp/worker.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await start();
