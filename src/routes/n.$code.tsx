import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { noteBySignCode } from "@/lib/mes/api";

/**
 * /n/<קוד> — הכתובת שב־QR בתחתית תעודת המשלוח (בעלים 4.11). עובד במפעל שמחובר ומצלם תעודה חתומה: נפתחת התעודה.
 * כל מי שאחר רואה דף כללי בלבד, בלי פרטי תעודה. אין כאן חתימה: חותמים רק דרך אפליקציית הנהג, כי המקור נשאר אצל הלקוח.
 */
export const Route = createFileRoute("/n/$code")({
  component: NotePage,
  head: () => ({ meta: [{ title: "תעודת משלוח · GOLD FLOW" }, { name: "robots", content: "noindex" }] }),
});

function NotePage() {
  const { code } = Route.useParams();
  const navigate = useNavigate();
  const [looking, setLooking] = useState(true);

  useEffect(() => {
    let live = true;
    noteBySignCode({ data: { code } })
      .then((res) => {
        if (!live) return;
        // ספק חיצוני: החתימה על התעודה שלו (בעלים 10.11)
        if (res.ok && res.data.startsWith("supplier:")) void navigate({ to: "/supplier-sign/$id", params: { id: res.data.slice(9) }, replace: true });
        else if (res.ok && res.data) void navigate({ to: "/ship/$id", params: { id: res.data }, replace: true });
        else setLooking(false);
      })
      .catch(() => {
        // לא מחובר: הדף הכללי
        if (live) setLooking(false);
      });
    return () => {
      live = false;
    };
  }, [code, navigate]);

  return (
    <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-center">
      <div className="grid max-w-sm gap-2">
        <h1 className="text-xl font-bold">תעודת משלוח של אות הזהב</h1>
        <p className="text-sm text-muted">{looking ? "טוען…" : "הקוד הזה משמש את הנהג לאישור קבלת הסחורה. אין כאן פרטי תעודה."}</p>
      </div>
    </main>
  );
}
