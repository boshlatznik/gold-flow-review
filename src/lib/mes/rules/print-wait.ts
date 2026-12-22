/**
 * A sign or label printed while the plant's print computer can't be reached (the owner 13.12.2026: "צריך לדעת שנפל והמדפסת לא זמינה,
 * ברגע שיחזור תצא ההדפסה"). Most reports come from phones on cellular, so a worker can report while the plant's own line is down; the
 * print agent (or GOLD FLOW Server) on the plant's computer then can't fetch the job. Until now such a job expired after 15 minutes
 * (JOB_FRESH_MIN) and never printed, while the screen said it would print when the agent connects.
 *
 * Now: a job made while nothing that prints to that printer is connected waits up to OFFLINE_WAIT_HOURS (print_jobs.expires_at, the
 * column the fax already uses) and prints by itself when the computer is back. A job made while it IS connected keeps the 15 minutes:
 * a sign that waited a quarter of an hour on a working line is still never printed by surprise.
 */
export const OFFLINE_WAIT_HOURS = 12;

/** the screen's line (Hebrew source; en / th / hi in the books' server maps) */
export const WAITS_FOR_LINE = "אין חיבור למחשב ההדפסה במפעל (ייתכן שהאינטרנט במפעל נפל). ההדפסה שמורה ותצא לבד כשהחיבור יחזור: אין צורך להדפיס שוב";
/** the job's error when the line did not come back in time */
export const LINE_NEVER_BACK = `לא הודפס: החיבור למחשב ההדפסה במפעל לא חזר תוך ${OFFLINE_WAIT_HOURS} שעות. להדפיס שוב מהמסך`;
