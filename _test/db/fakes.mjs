// מעטפות במקום TanStack Start, האימות, better-auth ומדפסת ה־QL-800.
import { writeFile } from "./fake-fs.mjs";

const state = (globalThis.__netiv ??= { userId: "", spoolFail: false, qlFail: false, log: false });

export function createServerFn() {
  let validate = (x) => x;
  // השער כמו באתר (src/lib/auth/middleware.ts): משתמש של מפעל ניסיון ("trial-…") נדחה בכל פעולה עם authMiddleware,
  // ונכנס רק לפעולה שנפתחה לניסיון (trialAuthMiddleware) או לפעולה ציבורית (publicMiddleware — הדלת)
  let gate = "none";
  const builder = {
    validator(fn) {
      validate = fn;
      return builder;
    },
    middleware(list = []) {
      gate = list.includes(publicMiddleware) || list.includes(agentLinkMiddleware)
        ? "public"
        : list.includes(trialAuthMiddleware)
          ? "trial"
          : list.includes(profileAuthMiddleware)
            ? "profile"
            : list.includes(clockAuthMiddleware)
              ? "clock"
              : list.includes(authMiddleware)
                ? "auth"
                : "none";
      return builder;
    },
    handler(fn) {
      return async (input) => {
        if ((gate === "auth" || gate === "clock") && String(state.userId ?? "").startsWith("trial-")) throw new Error("Not available in the trial");
        // site login from the clock (src/lib/auth/middleware.ts): authMiddleware / trialAuthMiddleware refuse a member with no permission;
        // the punch (clockAuthMiddleware) and bootstrap (profileAuthMiddleware) do not. Only where a test turns it on (state.loginGate),
        // so the rest of the suite runs no extra query
        if (state.loginGate && (gate === "auth" || gate === "trial") && !String(state.userId ?? "").startsWith("trial-")) {
          const { assertLoginGate } = await import("../../src/modules/attendance/server/login-gate.server.ts");
          await assertLoginGate(state.userId, state.session ?? null);
        }
        const context = gate === "public" ? { ipHash: state.ipHash ?? "" } : { userId: state.userId, session: state.session ?? null };
        return fn({ data: validate(input), context });
      };
    },
  };
  return builder;
}

/** כמו באתר בצד השרת: הפונקציה עצמה (בדפדפן הקומפיילר מחליף את הגוף) */
export function createServerOnlyFn(fn) {
  return fn;
}

export const authMiddleware = { gate: "auth" };
export const trialAuthMiddleware = { gate: "trial" };
export const clockAuthMiddleware = { gate: "clock" };
export const profileAuthMiddleware = { gate: "profile" };
export const publicMiddleware = { gate: "public" };
// דף התמחור לסוכן (api/agent.ts): ציבורי — קוד הגישה בקישור הוא ההרשאה
export const agentLinkMiddleware = { gate: "public" };

export async function hashPassword(p) {
  return `hashed:${p}`;
}

export async function renderQl800(boxes, outFile) {
  if (state.qlFail) throw new Error("QL-800 offline (בדיקה)");
  await writeFile(outFile, new Uint8Array([boxes.length]));
}
