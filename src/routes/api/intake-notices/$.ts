// בוט הוואטסאפ והמכירות: תור ההודעות לעובדת המשרד על טיוטות שנפתחו אוטומטית. GET /api/intake-notices/pending · POST /api/intake-notices/ack.
// הלוגיקה: src/lib/mes/mail/intake-notices.server.ts. ההוראות לבוט: docs/intake-notices-bot.md
import { createFileRoute } from "@tanstack/react-router";
import { handleIntakeNotices } from "@/lib/mes/mail/intake-notices.server";

const handle = ({ request, params }: { request: Request; params: { _splat?: string } }) => handleIntakeNotices(request, String(params._splat ?? ""));

export const Route = createFileRoute("/api/intake-notices/$")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
      PUT: handle,
      PATCH: handle,
      DELETE: handle,
    },
  },
});
