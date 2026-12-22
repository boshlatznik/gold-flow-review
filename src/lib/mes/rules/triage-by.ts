/**
 * מי החליט כשהמיון האוטומטי של תור הקליטה פעיל (mail_proposals.decided_by_name, היומן). קובץ קטן בלי תלויות:
 * גם מסך האישורים (approvals.tsx, "החזר לתור") בודק אותו, בלי למשוך את כלל המיון (rules/intake-triage.ts) לדפדפן.
 */
export const TRIAGE_BY = "מערכת (מיון אוטומטי)";
