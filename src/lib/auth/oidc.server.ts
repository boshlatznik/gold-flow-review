import { getRequest } from "@tanstack/react-start/server";
import { noteOidcToken } from "@/lib/mes/ai/client";

/** Vercel שולח לכל בקשה את אסימון ה־OIDC של הפרויקט (x-vercel-oidc-token) — נשמר לקריאות AI דרך ה־Gateway */
export function noteOidcFromRequest() {
  try {
    noteOidcToken(getRequest()?.headers.get("x-vercel-oidc-token"));
  } catch {
    // אין בקשה (בדיקות / סקריפט)
  }
}
