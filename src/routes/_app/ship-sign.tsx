/**
 * חתימה על כמה תעודות בטלפון של מנהל המחסן (בעלים 12.11.2026: "מנהל המחסן סורק מספר תעודות משלוח (סורק את הברקוד שלהם)
 * לצורך חתימה במסך הטלפון שלו. חתימה עוברת למסך התעודות החתומות עבור כל תעודה (חתימה אחת מרוכזת)").
 * 1. סורקים את ה־QR שבתחתית כל תעודה (או מקלידים מספר) לרשימה אחת, של לקוח אחד. מה שלא נחתם (טיוטה, מבוטלת, כבר חתומה, לקוח אחר) לא נכנס.
 * 2. מי שמקבל כותב שם וחותם פעם אחת. 3. השרת (api/sign-many) סוגר כל תעודה כמו חתימה בודדת, הכל או כלום.
 */
import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mes-ui";
import { SignNotes } from "@/components/sign-notes";

export const Route = createFileRoute("/_app/ship-sign")({
  component: ShipSignPage,
});

function ShipSignPage() {
  return (
    <Shell title="חתימה על תעודות" backTo="/ship-scan" hint="סורקים את ה־QR שבתחתית כל תעודה. מי שמקבל חותם פעם אחת על כולן">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <SignNotes />
      </div>
    </Shell>
  );
}
