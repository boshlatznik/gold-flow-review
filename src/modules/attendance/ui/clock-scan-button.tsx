import { useState } from "react";
import { ScanLine } from "lucide-react";
import { ScanDialog } from "@/components/scan-dialog";
import { useT } from "@/lib/i18n";
import { parseClockLink } from "@/modules/attendance/rules/code";

/**
 * "סריקת שעון" at the top of every screen for a worker who punches on GOLD FLOW (the owner 13.12.2026: "לאחר הכניסה לכל עובד יהיה כפתור
 * סריקת ברקוד - למעלה"). The camera reads the entrance clock's QR and opens /punch with it, where the worker presses in / out; an exit
 * punch signs them out (punch-page.tsx). Any other code: a short message, nothing opens.
 */
export function ClockScanButton() {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [wrong, setWrong] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setWrong(false);
          setOpen(true);
        }}
        aria-label={t("att.scanClock")}
        title={wrong ? t("login.clockNotClock") : t("att.scanClock")}
        data-testid="clock-scan-button"
        className={`grid size-10 shrink-0 place-items-center rounded-lg hover:bg-paper hover:text-title ${wrong ? "text-late-ink" : "text-muted"}`}
      >
        <ScanLine className="size-5" aria-hidden />
      </button>
      {open ? (
        <ScanDialog
          onClose={() => setOpen(false)}
          onCode={(text) => {
            setOpen(false);
            const l = parseClockLink(text, window.location.origin);
            if (!l) {
              setWrong(true);
              window.alert(t("login.clockNotClock"));
              return;
            }
            window.location.assign(`/punch?k=${encodeURIComponent(l.k)}&t=${l.t}&c=${l.c}`);
          }}
        />
      ) : null}
    </>
  );
}
