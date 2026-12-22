// מיקום לתחנה מקישור של וייז או גוגל מפות (בעלים 18.11: "תחפש כתובות דרך וייז"). וייז חוסם חיפוש מהשרת, אז מדביקים קישור.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readLatLng } from "@/lib/mes/truck-plan.server";

const near = (p: { lat: number; lng: number } | null, lat: number, lng: number) => {
  assert.ok(p, "read a place");
  assert.ok(Math.abs(p.lat - lat) < 0.001 && Math.abs(p.lng - lng) < 0.001, JSON.stringify(p));
};

test("18.11: a place is read from plain numbers, a Waze link (site or share) and a Google Maps link; outside Israel or a name is refused", () => {
  near(readLatLng("32.0853, 34.7818"), 32.0853, 34.7818);
  near(readLatLng("32.0853 34.7818"), 32.0853, 34.7818);
  // אתר וייז אחרי שבוחרים מקום
  near(readLatLng("https://www.waze.com/he/live-map/directions?to=ll.32.79405%2C35.0471&from=place.xyz"), 32.79405, 35.0471);
  near(readLatLng("https://waze.com/ul?ll=31.2518,34.7913&navigate=yes"), 31.2518, 34.7913);
  // "שיתוף" באפליקציה: geohash. sv8wx2zq ≈ תל אביב
  near(readLatLng("https://waze.com/ul/hsv8wx2zq"), 32.0853, 34.7818);
  // גוגל מפות: המקום עצמו (!3d!4d) קודם למרכז המפה (@)
  near(readLatLng("https://www.google.com/maps/place/x/@32.1,34.9,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d32.0853!4d34.7818"), 32.0853, 34.7818);
  near(readLatLng("https://maps.google.com/?q=32.0853,34.7818"), 32.0853, 34.7818);
  assert.equal(readLatLng("לקוח כב"), null, "a name the browser filled in");
  assert.equal(readLatLng("40.7128, -74.0060"), null, "New York");
  assert.equal(readLatLng("https://example.com/?ll=32.08,34.78"), null, "only map sites");
});
