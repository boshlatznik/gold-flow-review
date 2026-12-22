import { BarButton } from "@/components/mes-ui";
import { QuoteDocSheet } from "@/components/quote-doc";
import type { CustomerCard } from "@/lib/mes/catalog";
import type { PriceBook, QuoteCharge } from "@/lib/mes/quote";
import type { QuoteCard } from "@/lib/mes/quote-api";
import { layoutFileUrl } from "@/lib/mes/rules/die-layout";
import { QUOTE_VALID_DAYS, quoteDocFromQuote } from "@/lib/mes/rules/quote-doc";
import { printAfterPaint } from "@/lib/next-paint";

type SheetProps = {
  quote: QuoteCard;
  card?: CustomerCard;
  seller: string;
  book?: PriceBook | null;
  /** איש הקשר שנבחר בהצעה (אחרת — מכרטיס הלקוח) */
  contact?: { name: string; role: string } | null;
  /** המבלט חדש (מהחישוב במסך) — "כוללים מבלט חדש" במכתב */
  newDie?: boolean;
  /** חיובים מחוץ למחיר היחידה (מהחישוב במסך): מבלט בשורה נפרדת ותוספות */
  charges?: QuoteCharge[];
  /** לפריטים הנוספים בהצעה, באותו סדר (בעלים 18.11) */
  more?: { newDie: boolean; charges: QuoteCharge[] }[];
  /** מע״מ ומטבע המפעל (profile.locale). חסר — אות הזהב: 0.18 / ILS */
  vatRate?: number;
  currency?: string;
};

/**
 * מכתב הצעת המחיר (A4): להדפסה, ולצירוף כ־PDF במייל. אותו מכתב כמו בדף הסוכן (components/quote-doc.tsx);
 * המחיר — מחיר המכירה שנקבע בהצעה, ותנאי התשלום מההצעה או מכרטיס הלקוח
 */
export function QuoteSheet({ quote, card, seller, book, contact, newDie = false, charges = [], more = [], vatRate, currency }: SheetProps) {
  const layout = quote.input.layout;
  const doc = quoteDocFromQuote({
    quoteNo: quote.quoteNo,
    date: quote.createdAt,
    version: quote.version,
    description: quote.description,
    input: quote.input,
    book,
    card,
    contact,
    seller,
    vatRate,
    currency,
    newDie,
    charges,
    validDays: book?.quoteValidDays ?? QUOTE_VALID_DAYS,
    previewUrl: layout?.files.preview ? layoutFileUrl(layout.files.preview) : "",
    more: quote.input.more.map((item, i) => ({
      newDie: more[i]?.newDie ?? false,
      charges: more[i]?.charges ?? [],
      previewUrl: item.layout?.files.preview ? layoutFileUrl(item.layout.files.preview) : "",
    })),
  });
  return <QuoteDocSheet doc={doc} />;
}

/** חלון ההדפסה: המכתב, הדפסה וסגירה (השליחה במייל — מהמסך, מ־Gmail של המערכת) */
export function QuoteLetter({ onClose, ...sheet }: SheetProps & { onClose: () => void }) {
  return (
    <div className="quote-print fixed inset-0 z-50 overflow-auto bg-ink/40 p-4" role="dialog" aria-label="מכתב הצעת המחיר">
      <QuoteSheet {...sheet} />
      <div className="no-print mx-auto mt-3 flex w-full max-w-[210mm] flex-wrap gap-2">
        <BarButton onClick={printAfterPaint}>הדפסה</BarButton>
        <BarButton tone="ghost" onClick={onClose}>
          סגור
        </BarButton>
      </div>
    </div>
  );
}
