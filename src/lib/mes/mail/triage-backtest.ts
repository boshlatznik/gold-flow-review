/**
 * הבדיקה לאחור של המיון האוטומטי (rules/intake-triage.ts), החלק הטהור: מהשורות השמורות (הצעה + מייל + תפקיד השולח) — מה הכלל היה
 * מחליט, מול מה שאנשים עשו בפועל. הסקריפט scripts/intake-triage-backtest.ts קורא את השורות מהמסד (קריאה בלבד) ומדפיס את הדוח.
 *
 * מה שאנשים עשו (humanLabel):
 *   order     — אושרה בידי אדם (נפתחה הזמנה)
 *   duplicate — נדחתה בידי אדם ככפילות / "כבר נפתחה" (הזמנה, אבל קיימת)
 *   not_order — נדחתה בידי אדם מכל סיבה אחרת (לא רלוונטי)
 *   system    — הוחלט בידי המערכת (xAI, סגירת כפילות, מיון): לא נספר בדיוק, רק בכמות
 *   open      — עוד בתור
 * דיוק הסגירה = (not_order + duplicate) / כל מה שאדם החליט עליו מתוך מה שהיה נסגר. סגירה של הזמנה שאדם אישר = טעות.
 * דיוק הטיוטה = order / כל מה שאדם החליט עליו מתוך מה שהיה הופך לטיוטה.
 *
 * הפלט: מספרים מצטברים ומזהי הצעות בלבד. לא נושא, לא שולח, לא גוף מייל ולא שמות קבצים.
 */
import { triageIntake, TRIAGE, TRIAGE_RULE_VERSION, type Triage, type TriageCategory, type TriageDecision } from "@/lib/mes/rules/intake-triage";

export type BacktestRow = {
  id: string;
  kind: string;
  status: string;
  payload: string | null;
  decided_by_name: string | null;
  reason: string | null;
  subject: string | null;
  from_address: string | null;
  excerpt: string | null;
  /** mail_messages.attachments: JSON של [{ name, contentType, size }] */
  attachments: string | null;
  /** mail_routes.role */
  role: string | null;
};

export type HumanLabel = "order" | "duplicate" | "not_order" | "system" | "open";

/** מי שאינו אדם: "מערכת…", "xAI", ריק */
export function systemDecider(name: string | null | undefined): boolean {
  const n = String(name ?? "").trim();
  return !n || n === "xAI" || n.startsWith("מערכת") || /^(?:system|bot)\b/i.test(n);
}

export function humanLabel(row: Pick<BacktestRow, "kind" | "status" | "decided_by_name" | "reason">): HumanLabel {
  if (row.status === "pending" || row.status === "blocked") return "open";
  if (row.status !== "approved" && row.status !== "rejected") return "open";
  if (systemDecider(row.decided_by_name)) return "system";
  if (row.status === "approved") return "order";
  const reason = String(row.reason ?? "").trim();
  if (/^כפילות|כבר נפתח|already/i.test(reason) || row.kind === "already_open" || row.kind === "update") return "duplicate";
  return "not_order";
}

const parse = <T>(text: string | null | undefined, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** ההחלטה שנרשמה בזמן אמת במצב צל (payload.triage, #145), כשיש */
export function recordedTriage(row: Pick<BacktestRow, "payload">): Triage | null {
  const t = parse<Record<string, unknown>>(row.payload, {}).triage as Partial<Triage> | undefined;
  if (!t || typeof t !== "object" || !["draft", "dismiss", "review", "keep"].includes(String(t.decision))) return null;
  return {
    decision: t.decision as TriageDecision,
    category: (t.category ?? "") as TriageCategory,
    score: typeof t.score === "number" ? t.score : 0,
    reasons: Array.isArray(t.reasons) ? t.reasons.map(String) : [],
    signals: (t.signals ?? {}) as Triage["signals"],
    version: String(t.version ?? ""),
  };
}

/** ההחלטה של הכלל על שורה שמורה. recorded — מה שנרשם בזמן אמת במצב צל, כשיש; אחרת מחושב מחדש */
export function triageRow(row: BacktestRow, opts: { draftScore?: number; recorded?: boolean } = {}): Triage {
  if (opts.recorded) {
    const live = recordedTriage(row);
    if (live) return live;
  }
  const p = parse<Record<string, unknown>>(row.payload, {});
  const files = parse<{ name?: string; contentType?: string }[]>(row.attachments, []);
  const confidence = (p.confidence as { score?: number } | undefined)?.score;
  return triageIntake(
    {
      kind: row.kind,
      subject: row.subject ?? "",
      from: row.from_address ?? "",
      body: row.excerpt ?? "",
      senderRole: row.role ?? "",
      files: (Array.isArray(files) ? files : []).map((f) => ({ name: String(f?.name ?? ""), mime: String(f?.contentType ?? "") })),
      gate: (p.gate as never) ?? null,
      order: (p.order as never) ?? null,
      file: String(p.file ?? ""),
      known: (p.update as never) ?? null,
      duplicates: Array.isArray(p.duplicates) ? p.duplicates.length : 0,
      customerNew: p.customerNew === true,
      confidence: typeof confidence === "number" ? confidence : null,
    },
    opts,
  );
}

type Tally = Record<HumanLabel, number>;
const emptyTally = (): Tally => ({ order: 0, duplicate: 0, not_order: 0, system: 0, open: 0 });
const decidedOf = (t: Tally) => t.order + t.duplicate + t.not_order;
const pct = (num: number, den: number) => (den ? Math.round((num / den) * 1000) / 10 : null);

export type BacktestSummary = {
  version: string;
  draftScore: number;
  rows: number;
  newOrders: number;
  byDecision: Record<TriageDecision, Tally>;
  /** דיוק הסגירה (%) — null כשאין החלטות אדם */
  dismissPrecision: number | null;
  /** דיוק הטיוטה (%) */
  draftPrecision: number | null;
  /** כמה מהזמנות חדשות היו מוכרעות אוטומטית (טיוטה או סגירה), % */
  coverage: number | null;
  /** סגירות שאדם אישר (טעויות): מזהים וקטגוריה בלבד */
  falseDismissals: { id: string; category: TriageCategory }[];
  /** טיוטות שאדם דחה: מזהים בלבד */
  falseDrafts: { id: string; label: HumanLabel }[];
  byCategory: Record<string, Tally>;
  /** כל סף אפשרי לטיוטה: כמה היו טיוטה, ודיוק */
  sweep: { draftScore: number; drafts: number; decided: number; precision: number | null }[];
  /** הזמנות שאדם אישר ונשארו "לבדיקה": למה (הסיבה הראשונה), כמה */
  reviewOrdersWhy: Record<string, number>;
  /** הדוח לפי מה שנרשם בזמן אמת במצב צל (payload.triage), לא חישוב מחדש */
  recorded: boolean;
  /** כמה הצעות יש להן החלטה שנרשמה בזמן אמת */
  liveRecorded: number;
  /** לכל הצעה: מזהה, סוג, ההחלטה, הקטגוריה, הציון ומה שאנשים עשו — להשוואה מול הבוט (מזהים בלבד) */
  ids: { id: string; kind: string; decision: TriageDecision; category: TriageCategory; score: number; label: HumanLabel; live: boolean }[];
};

export function summarize(rows: BacktestRow[], opts: { draftScore?: number; sweep?: number[]; recorded?: boolean } = {}): BacktestSummary {
  const draftScore = opts.draftScore ?? TRIAGE.draftScore;
  const recorded = Boolean(opts.recorded);
  const byDecision: Record<TriageDecision, Tally> = { draft: emptyTally(), dismiss: emptyTally(), review: emptyTally(), keep: emptyTally() };
  const byCategory: Record<string, Tally> = {};
  const falseDismissals: BacktestSummary["falseDismissals"] = [];
  const falseDrafts: BacktestSummary["falseDrafts"] = [];
  const reviewOrdersWhy: Record<string, number> = {};
  const labelled = rows.map((row) => ({ row, label: humanLabel(row) }));
  let newOrders = 0;
  let liveRecorded = 0;
  for (const { row, label } of labelled) {
    const t = triageRow(row, { draftScore, recorded });
    if (row.kind === "new_order") newOrders += 1;
    if (recordedTriage(row)) liveRecorded += 1;
    byDecision[t.decision][label] += 1;
    if (t.decision === "dismiss") {
      const key = t.category || "other";
      byCategory[key] ??= emptyTally();
      byCategory[key]![label] += 1;
      if (label === "order") falseDismissals.push({ id: row.id, category: t.category });
    }
    if (t.decision === "draft" && (label === "not_order" || label === "duplicate")) falseDrafts.push({ id: row.id, label });
    if (t.decision === "review" && label === "order") {
      const why = (t.reasons[0] ?? "").replace(/\d+%/g, "N%").replace(/ביטחון N% \(סף N%\)/, "ביטחון מתחת לסף");
      reviewOrdersWhy[why] = (reviewOrdersWhy[why] ?? 0) + 1;
    }
  }
  const d = byDecision.dismiss;
  const dr = byDecision.draft;
  const sweep = (opts.sweep ?? [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]).map((s) => {
    let drafts = 0;
    let good = 0;
    let decided = 0;
    for (const { row, label } of labelled) {
      if (triageRow(row, { draftScore: s }).decision !== "draft") continue;
      drafts += 1;
      if (label === "order" || label === "duplicate" || label === "not_order") decided += 1;
      if (label === "order") good += 1;
    }
    return { draftScore: s, drafts, decided, precision: pct(good, decided) };
  });
  return {
    version: TRIAGE_RULE_VERSION,
    draftScore,
    rows: rows.length,
    newOrders,
    byDecision,
    dismissPrecision: pct(d.not_order + d.duplicate, decidedOf(d)),
    draftPrecision: pct(dr.order, decidedOf(dr)),
    coverage: pct(
      labelled.filter(({ row }) => row.kind === "new_order" && ["draft", "dismiss"].includes(triageRow(row, { draftScore, recorded }).decision)).length,
      newOrders,
    ),
    falseDismissals,
    falseDrafts,
    byCategory,
    sweep,
    reviewOrdersWhy,
    recorded,
    liveRecorded,
    ids: labelled.map(({ row, label }) => {
      const t = triageRow(row, { draftScore, recorded });
      return { id: row.id, kind: row.kind, decision: t.decision, category: t.category, score: t.score, label, live: Boolean(recordedTriage(row)) };
    }),
  };
}

const LABELS: HumanLabel[] = ["order", "duplicate", "not_order", "system", "open"];
/** מתחת לזה הדיוק מסומן כמדגם קטן */
export const SMALL_SAMPLE = 100;

/** הדוח כ־Markdown (לסיכום של GitHub Actions ולמסוף) — מספרים ומזהים בלבד */
export function toMarkdown(s: BacktestSummary, meta: { days: number; since: string; plant?: string; ids?: boolean }): string {
  const row = (name: string, t: Tally) => `| ${name} | ${LABELS.map((l) => t[l]).join(" | ")} | ${decidedOf(t)} |`;
  const head = `| | ${LABELS.join(" | ")} | decided by a person |\n|---|${LABELS.map(() => "---").join("|")}|---|`;
  const show = (v: number | null) => (v === null ? "—" : `${v}%`);
  /** הדיוק עם המכנה; מתחת ל־100 החלטות — מסומן: 99% על מדגם קטן אינו עובר (ביקורת ה־CTO על #142) */
  const withN = (v: number | null, n: number) => `${show(v)} (n=${n})${n < SMALL_SAMPLE ? " ⚠️ n < 100: not enough to pass" : ""}`;
  const lines = [
    `## Intake triage backtest (rule v${s.version})`,
    `Window: since ${meta.since}${meta.plant ? `, plant ${meta.plant}` : ""}. Read only. Proposals: ${s.rows}, of them new orders: ${s.newOrders}. ${s.recorded ? `Decisions: as recorded live in shadow (payload.triage) for ${s.liveRecorded} of ${s.rows}; the rest computed now.` : `Decisions: computed now by the rule (live shadow records: ${s.liveRecorded}).`}`,
    "",
    `- **Auto-close precision:** ${withN(s.dismissPrecision, decidedOf(s.byDecision.dismiss))} (target ≥ 99%) — ${s.falseDismissals.length} of them were real orders. Also in the close band but decided by the system (xAI / מערכת), not counted: ${s.byDecision.dismiss.system}; still open: ${s.byDecision.dismiss.open}.`,
    `- **Auto-draft precision** at score ≥ ${s.draftScore}: ${withN(s.draftPrecision, decidedOf(s.byDecision.draft))} — ${s.falseDrafts.length} rejected. Decided by the system, not counted: ${s.byDecision.draft.system}.`,
    `- **Coverage:** ${show(s.coverage)} of new orders decided automatically (draft or close); the rest go to "לבדיקה".`,
    "",
    "### What the rule decides vs what people did",
    head,
    row("draft", s.byDecision.draft),
    row("dismiss", s.byDecision.dismiss),
    row("review", s.byDecision.review),
    row("keep (existing route)", s.byDecision.keep),
    "",
    "### Auto-close by category",
    head,
    ...Object.entries(s.byCategory).map(([k, t]) => row(k, t)),
    "",
    "### Draft threshold sweep",
    "| score ≥ | drafts | decided by a person | precision |",
    "|---|---|---|---|",
    ...s.sweep.map((w) => `| ${w.draftScore} | ${w.drafts} | ${w.decided} | ${withN(w.precision, w.decided)} |`),
    "",
    "### Orders a person approved that the rule left for review (first reason)",
    ...Object.entries(s.reviewOrdersWhy)
      .sort((a, b) => b[1] - a[1])
      .map(([why, n]) => `- ${n} × ${why}`),
    "",
    `### Wrong auto-closes (proposal ids): ${s.falseDismissals.length ? s.falseDismissals.map((f) => `${f.id} (${f.category || "other"})`).join(", ") : "none"}`,
    `### Wrong auto-drafts (proposal ids): ${s.falseDrafts.length ? s.falseDrafts.map((f) => `${f.id} (${f.label})`).join(", ") : "none"}`,
    ...(meta.ids
      ? ["", "### Per proposal (ids only)", "| id | kind | decision | category | score | person | live |", "|---|---|---|---|---|---|---|", ...s.ids.map((r) => `| ${r.id} | ${r.kind} | ${r.decision} | ${r.category || "—"} | ${r.score} | ${r.label} | ${r.live ? "yes" : "no"} |`)]
      : []),
  ];
  return lines.join("\n");
}
