// משיכת מיילים מ־Microsoft 365 הוסרה: תיבות 365 מעבירות לתיבת ה־Gmail (RULE של FORWARD), ומשם נקלט הכל.
// הכתובת נשארת כדי שמנוי ישן של Graph יקבל תשובה ברורה ולא שגיאת שרת.
import { createFileRoute } from "@tanstack/react-router";

const gone = () => new Response("Microsoft 365 pull removed — mail comes through the Gmail inbox", { status: 410 });

export const Route = createFileRoute("/api/graph/$")({
  server: { handlers: { POST: gone, GET: gone } },
});
