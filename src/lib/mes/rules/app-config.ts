/**
 * The one app (the owner 2.12, docs/specs/one-app.md, bridge contract docs/specs/one-app-bridge.md §5.1): what GET /api/app/config answers.
 * Pure. With the plant module new_app off, or nobody signed in, the answer is { newApp: false } and nothing else, so the shell stays v1.0.21.
 */
import type { MobileRole } from "./mobile-roles";

export const APP_PROTOCOL = 1;
/** the oldest shell the site still serves (bridge §6) */
export const MIN_SHELL = "2.0.0";
export const CONFIG_POLL_SEC = 3600;

export type AppMode = "user" | "truck";
export type AppLang = "he" | "en" | "th" | "hi";
export type AppConfig =
  | { newApp: false }
  | {
      newApp: true;
      mode: AppMode;
      /** the page the shell loads after sign-in; truck mode always loads the driver page */
      home: string | null;
      roles: MobileRole[];
      lang: AppLang;
      channel: "stable" | "beta";
      minShell: string;
      minProtocol: number;
      poll: { configSec: number };
      /** reserved: no push provider in protocol 1 (CTO 2.12) */
      push: null;
      /** truck mode: this phone is a company device that stays in the vehicle and sends its position all the time (the owner 2.12) */
      companyDevice: boolean;
    };

export const APP_OFF: AppConfig = { newApp: false };

const HOME: Record<MobileRole, string> = { owner: "/m", dispatcher: "/m", warehouse: "/m/warehouse", office: "/m" };

/** the home page by role: the first role (rules/mobile-roles.ts order: owner, dispatcher, warehouse); none = the site's own home */
export function appHome(roles: MobileRole[]): string {
  const first = roles[0];
  return first ? HOME[first] : "/";
}

export const appLang = (v: unknown): AppLang => (v === "en" || v === "th" || v === "hi" ? v : "he");

export function appConfig(input: { newApp: boolean; mode: AppMode; roles: MobileRole[]; lang?: unknown; beta?: boolean; companyDevice?: boolean }): AppConfig {
  if (!input.newApp) return APP_OFF;
  return {
    newApp: true,
    mode: input.mode,
    home: input.mode === "truck" ? null : appHome(input.roles),
    roles: input.mode === "truck" ? [] : input.roles,
    lang: appLang(input.lang),
    channel: input.beta ? "beta" : "stable",
    minShell: MIN_SHELL,
    minProtocol: APP_PROTOCOL,
    poll: { configSec: CONFIG_POLL_SEC },
    push: null,
    companyDevice: input.mode === "truck" && Boolean(input.companyDevice),
  };
}
