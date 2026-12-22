/**
 * חיפוש מקום (server-only), משותף למסך (findPlaces) ולטלפון של הנהג (find-places).
 * הלוגיקה עצמה — מצבים, מגבלת חיפושים — ב־rules/place-search.ts. כאן מחברים אותה לגוגל, למטמון ולמכסה החודשית.
 */
import { getSql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { GoogleError, googleRouteReady, searchPlaces } from "@/lib/mes/google-route.server";
import { createLimiter } from "@/lib/mes/rules/mail-contact-form";
import { PLACE_LIMITS, runPlaceSearch, type PlaceSearch } from "@/lib/mes/rules/place-search";
import { reserve } from "@/lib/mes/truck-plan.server";

const limiter = createLimiter(PLACE_LIMITS);

/** userKey: מי מחפש (משתמש / מכשיר), למגבלה לכל אחד */
export function placeSearchFor(plantId: string, userKey: string, text: string): Promise<PlaceSearch> {
  return runPlaceSearch(
    {
      ready: googleRouteReady,
      limiter,
      now: Date.now,
      isGoogleError: (e) => e instanceof GoogleError,
      search: (q) =>
        searchPlaces(q, async () => {
          if (!(await reserve(await getSql(), plantId, "geocodes", 1))) throw new MesError("הגענו לגבול איתור הכתובות החודש");
        }),
    },
    userKey,
    text,
  );
}
