/**
 * A worker who only punches the clock (the owner 16.12.2026: "משתמש שאין לו כניסה והרשאה למכונות לאחר סריקת הברקוד יגיע לרישום הטלפון
 * מיידית. אין מסך נוסף, עובדים שמחתימים בלבד ללא שימוש נוסף באתר"): a GOLD FLOW clock worker with no use of the site, i.e. an operator
 * with no machine, no manager role, no module grant, not a sales agent, not a supplier's user and not a trial buyer.
 * For such a worker the manager's one-time "רישום טלפון" link is the whole permission: the phone goes straight to the registration, with
 * no sign-in screen (api.ts phoneEnrollGuest*). Anyone else still signs in first, as before.
 */
export type PunchOnlyWho = {
  role: "manager" | "operator";
  roles?: readonly string[];
  machines: readonly unknown[];
  grants?: readonly string[];
  salesAgent?: boolean;
  partnerId?: string;
  trial?: unknown;
  clockPunch?: boolean;
};

export function punchOnly(w: PunchOnlyWho): boolean {
  return (
    w.role === "operator" &&
    w.clockPunch === true &&
    !w.roles?.length &&
    !w.machines.length &&
    !w.grants?.length &&
    !w.salesAgent &&
    !w.partnerId &&
    !w.trial
  );
}

/** the link's page is for someone who signs in first: the sign-in, which returns to the same link (routes/login.tsx ?next=) */
export function enrollSignInHref(href: string): string {
  return `/login?next=${encodeURIComponent(href)}`;
}
