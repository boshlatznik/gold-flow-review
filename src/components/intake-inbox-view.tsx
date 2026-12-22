/**
 * תיקוני המשרד לקריאת ההזמנות, בתיבת ההזמנות (the owner 1.12): ברירת מחדל לפי לקוח, מתג ללפי כלל (שדה), חיפוש ומסננים.
 * הקיבוץ, הסיכום והתוויות הם פונקציות טהורות ב־rules/intake-inbox.ts; כאן רק התצוגה. נטען בפתיחת הלוח, בקריאה אחת (api intakeInbox),
 * והלקוחות מוצגים בדפים: פרטי הכרטיס נבנים רק כשהוא נפתח.
 * צבע רק איפה שיש לו משמעות: אדום רק לדיוק נמוך. לא משנה כלום.
 */
import { useEffect, useMemo, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { intakeInbox } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import {
  buildInbox,
  isLow,
  learnedLabel,
  shortWhen,
  valueLabel,
  type CustomerCard,
  type FieldBlock,
  type InboxExample,
  type InboxLearned,
  type InboxRaw,
  type InboxView,
  type RuleCard,
  type RuleCustomer,
} from "@/lib/mes/rules/intake-inbox";

const PAGE = 20;
const PERIODS = [7, 30, 90];
const BELOW = [0, 50, 70, 90];
const FIELD_KEY: Record<string, MessageKey> = {
  customer: "intake.field.customer",
  taxId: "intake.field.taxId",
  orderNo: "intake.field.orderNo",
  customerPo: "intake.field.customerPo",
  reference: "intake.field.reference",
  requestedDate: "intake.field.requestedDate",
  dueDate: "intake.field.dueDate",
  line: "intake.field.line",
  itemCode: "intake.field.itemCode",
  description: "intake.field.description",
  qty: "intake.field.qty",
  unitPrice: "intake.field.unitPrice",
  due: "intake.field.due",
  spec: "intake.field.spec",
  deliveryPlace: "intake.field.deliveryPlace",
  notes: "intake.field.notes",
  details: "intake.field.details",
};
const select = "h-11 rounded-lg border border-line bg-card px-3 text-sm text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint";

export function IntakeInboxView() {
  const { t } = useT();
  const [days, setDays] = useState(30);
  const [raw, setRaw] = useState<InboxRaw | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<InboxView>("customer");
  const [search, setSearch] = useState("");
  const [field, setField] = useState("");
  const [below, setBelow] = useState(0);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    intakeInbox({ data: { days } })
      .then((res) => {
        if (!live) return;
        if (res.ok) setRaw(res.data);
        else setError(res.error);
      })
      .catch(() => live && setError(t("accuracy.failed")))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
    // t is stable per language; reload only when the period changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const result = useMemo(() => (raw ? buildInbox(raw, { search, field, below: below || null }) : null), [raw, search, field, below]);
  useEffect(() => setShown(PAGE), [search, field, below, view, days]);

  const fieldName = (f: string) => (FIELD_KEY[f] ? t(FIELD_KEY[f]) : t("inbox.field.other"));
  const who = (c: string) => c || t("accuracy.noCustomer");
  const pct = (a: number | null) => (a === null ? "—" : `${a}%`);
  const when = (at: string) => (at ? shortWhen(fmtDateTime(at)) : "—");
  const tr = (key: string, params?: Record<string, string | number>) => t(key as MessageKey, params);
  const list = view === "customer" ? (result?.customers ?? []) : (result?.rules ?? []);
  const total = list.length;

  return (
    <section className="grid gap-3" data-testid="inbox-view">
      <div>
        <h3 className="text-lg font-bold text-title">{t("inbox.title")}</h3>
        <p className="text-sm text-muted">{t("inbox.hint")}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2" data-testid="inbox-controls">
        <div className="flex gap-1" role="group" aria-label={t("inbox.group")}>
          <BarButton tone={view === "customer" ? "action" : "ghost"} onClick={() => setView("customer")}>
            {t("inbox.by.customer")}
          </BarButton>
          <BarButton tone={view === "rule" ? "action" : "ghost"} onClick={() => setView("rule")}>
            {t("inbox.by.rule")}
          </BarButton>
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("inbox.search")}
          aria-label={t("inbox.search")}
          className="h-11 min-w-0 flex-1 basis-48 rounded-lg border border-line bg-card px-3 text-sm text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint"
        />
        <select className={select} value={field} onChange={(e) => setField(e.target.value)} aria-label={t("inbox.filter.field")}>
          <option value="">{t("inbox.filter.allFields")}</option>
          {(result?.fields ?? []).map((f) => (
            <option key={f} value={f}>
              {fieldName(f)}
            </option>
          ))}
        </select>
        <select className={select} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={t("inbox.filter.period")}>
          {PERIODS.map((d) => (
            <option key={d} value={d}>
              {t("inbox.period", { n: d })}
            </option>
          ))}
        </select>
        <select className={select} value={below} onChange={(e) => setBelow(Number(e.target.value))} aria-label={t("inbox.filter.below")}>
          {BELOW.map((b) => (
            <option key={b} value={b}>
              {b ? t("inbox.below", { n: b }) : t("inbox.below.all")}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <p className="text-sm font-semibold text-late-ink" role="alert">
          {error}
        </p>
      ) : null}
      {busy && !raw ? <p className="text-sm text-muted">{t("accuracy.loading")}</p> : null}

      {result ? (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="inbox-summary">
            <Stat label={t("inbox.sum.customers")} value={String(result.summary.customers)} />
            <Stat label={t("inbox.sum.corrections")} value={String(result.summary.corrections)} />
            <Stat label={t("inbox.sum.orders")} value={String(result.summary.orders)} />
            <Stat label={t("inbox.sum.accuracy")} value={pct(result.summary.accuracy)} low={isLow(result.summary.accuracy)} />
          </dl>
          {total === 0 ? <p className="rounded-lg border border-line bg-card px-3 py-4 text-sm text-muted">{t(raw && raw.tallies.length ? "inbox.none.filtered" : "accuracy.none")}</p> : null}
          <div className="grid gap-2" data-testid={view === "customer" ? "inbox-customers" : "inbox-rules"}>
            {view === "customer"
              ? result.customers.slice(0, shown).map((c) => <CustomerItem key={c.customer} card={c} fieldName={fieldName} who={who} pct={pct} when={when} tr={tr} />)
              : result.rules.slice(0, shown).map((r) => <RuleItem key={r.field} card={r} fieldName={fieldName} who={who} pct={pct} when={when} tr={tr} />)}
          </div>
          {total > shown ? (
            <div className="flex items-center gap-3">
              <BarButton tone="ghost" onClick={() => setShown(shown + PAGE)}>
                {t("inbox.more", { n: Math.min(PAGE, total - shown) })}
              </BarButton>
              <span className="text-xs text-muted tabular-nums">{t("inbox.shown", { a: shown, b: total })}</span>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

type Ctx = {
  fieldName: (f: string) => string;
  who: (c: string) => string;
  pct: (a: number | null) => string;
  when: (at: string) => string;
  tr: (key: string, params?: Record<string, string | number>) => string;
};

function Stat({ label, value, low }: { label: string; value: string; low?: boolean }) {
  return (
    <div className="rounded-lg border border-line bg-card px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`text-xl font-bold tabular-nums ${low ? "text-late-ink" : "text-title"}`}>{value}</dd>
    </div>
  );
}

/** read-correct share: red only when low */
function Accuracy({ value, pct, label }: { value: number | null; pct: (a: number | null) => string; label: string }) {
  return (
    <span className={`whitespace-nowrap text-sm font-bold tabular-nums ${isLow(value) ? "text-late-ink" : "text-title"}`} title={label}>
      {pct(value)}
    </span>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="whitespace-nowrap rounded-full border border-line bg-paper px-2 py-0.5 text-xs text-ink tabular-nums">{children}</span>;
}

function CustomerItem({ card, fieldName, who, pct, when, tr }: { card: CustomerCard } & Ctx) {
  const [open, setOpen] = useState(false);
  const { t } = useT();
  return (
    <details className="min-w-0 rounded-xl border border-line bg-card" data-customer={card.customer} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="grid cursor-pointer gap-1.5 px-3 py-2.5 sm:px-4">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-bold text-title">{who(card.customer)}</span>
          <span className="flex shrink-0 items-baseline gap-3">
            <span className="text-xs text-muted tabular-nums">{when(card.lastAt)}</span>
            <Accuracy value={card.accuracy} pct={pct} label={t("inbox.accuracy")} />
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted tabular-nums">{t("inbox.corrections", { n: card.corrections })}</span>
          {card.fields
            .filter((f) => f.corrections)
            .map((f) => (
              <Chip key={f.field}>
                {fieldName(f.field)} · {f.corrections}
              </Chip>
            ))}
        </span>
      </summary>
      {open ? (
        <div className="grid gap-3 border-t border-line px-3 py-3 sm:px-4">
          {card.fields
            .filter((f) => f.corrections)
            .map((f) => (
              <FieldRows key={f.field} block={f} title={fieldName(f.field)} pct={pct} when={when} tr={tr} />
            ))}
          {card.corrections === 0 ? <p className="text-sm text-muted">{t("inbox.noCorrections")}</p> : null}
          <Learned items={card.learned} field="" tr={tr} />
          <p className="text-xs text-muted tabular-nums">{t("inbox.orders", { orders: card.orders, clean: card.clean })}</p>
        </div>
      ) : null}
    </details>
  );
}

function RuleItem({ card, fieldName, who, pct, when, tr }: { card: RuleCard } & Ctx) {
  const [open, setOpen] = useState(false);
  const { t } = useT();
  return (
    <details className="min-w-0 rounded-xl border border-line bg-card" data-field={card.field} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="grid cursor-pointer gap-1.5 px-3 py-2.5 sm:px-4">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-bold text-title">{fieldName(card.field)}</span>
          <span className="flex shrink-0 items-baseline gap-3">
            <span className="text-xs text-muted tabular-nums">{when(card.lastAt)}</span>
            <Accuracy value={card.accuracy} pct={pct} label={t("inbox.accuracy")} />
          </span>
        </span>
        <span className="text-xs text-muted tabular-nums">{t("inbox.rule.summary", { n: card.corrections, c: card.customers.length })}</span>
      </summary>
      {open ? (
        <div className="grid gap-3 border-t border-line px-3 py-3 sm:px-4">
          {card.customers.map((c) => (
            <RuleCustomerRows key={c.customer} item={c} field={card.field} who={who} pct={pct} when={when} tr={tr} />
          ))}
        </div>
      ) : null}
    </details>
  );
}

function RuleCustomerRows({ item, field, who, pct, when, tr }: { item: RuleCustomer; field: string } & Pick<Ctx, "who" | "pct" | "when" | "tr">) {
  const { t } = useT();
  return (
    <div className="grid min-w-0 gap-1.5" data-customer={item.customer}>
      <p className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-sm font-semibold text-title">{who(item.customer)}</span>
        <span className="flex shrink-0 items-baseline gap-3 text-xs text-muted tabular-nums">
          <span>{t("inbox.corrections", { n: item.corrections })}</span>
          <Accuracy value={item.accuracy} pct={pct} label={t("inbox.accuracy")} />
        </span>
      </p>
      <Examples items={item.examples} field={field} when={when} tr={tr} />
      <Learned items={item.learned} field={field} tr={tr} />
    </div>
  );
}

function FieldRows({ block, title, pct, when, tr }: { block: FieldBlock; title: string } & Pick<Ctx, "pct" | "when" | "tr">) {
  const { t } = useT();
  return (
    <div className="grid min-w-0 gap-1.5" data-field={block.field}>
      <p className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold text-title">{title}</span>
        <span className="flex shrink-0 items-baseline gap-3 text-xs text-muted tabular-nums">
          <span>{t("inbox.corrections", { n: block.corrections })}</span>
          <Accuracy value={block.accuracy} pct={pct} label={t("inbox.accuracy")} />
        </span>
      </p>
      <Examples items={block.examples} field={block.field} when={when} tr={tr} />
    </div>
  );
}

/** the diff: what was read, muted and struck through, then what was saved, bold; an empty side is a muted dash */
function Examples({ items, field, when, tr }: { items: InboxExample[]; field: string } & Pick<Ctx, "when" | "tr">) {
  const dash = <span className="text-muted">—</span>;
  return (
    <ul className="grid divide-y divide-line rounded-lg border border-line">
      {items.map((x, i) => {
        const read = valueLabel(field, x.read, tr, "read");
        const saved = valueLabel(field, x.saved, tr, "saved");
        return (
          <li key={i} className="grid min-w-0 gap-x-3 gap-y-0.5 px-3 py-2 text-sm sm:grid-cols-[6rem_1fr_auto] sm:items-baseline">
            <bdi dir="ltr" className="text-start text-xs text-muted tabular-nums">
              {x.orderNo || "—"}
            </bdi>
            <span className="min-w-0 break-words">
              {read ? <bdi className="text-muted line-through decoration-muted/50">{read}</bdi> : dash}
              <span className="mx-1.5 text-muted" aria-hidden>
                ←
              </span>
              {saved ? <bdi className="font-semibold text-title">{saved}</bdi> : dash}
            </span>
            <span className="text-xs text-muted tabular-nums">{when(x.at)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** what the index has learned and will fill from history (customer_item_memory.fill) */
function Learned({ items, field, tr }: { items: InboxLearned[]; field: string; tr: Ctx["tr"] }) {
  const { t } = useT();
  const rows = items.map((l) => learnedLabel(l, tr)).filter((l) => l.fill || (field === "itemCode" && l.item));
  if (rows.length === 0) return null;
  return (
    <div className="grid gap-1 rounded-lg bg-paper px-3 py-2" data-testid="inbox-learned">
      <p className="text-xs font-semibold text-muted">{t("inbox.learned.title")}</p>
      {rows.map((l, i) => (
        <p key={i} className="min-w-0 break-words text-sm">
          <bdi className="font-semibold text-title">{l.item}</bdi>
          {l.fill ? <span className="text-ink"> · {l.fill}</span> : null}
        </p>
      ))}
    </div>
  );
}
