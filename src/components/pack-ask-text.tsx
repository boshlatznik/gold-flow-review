/**
 * הטקסט של שאלת האריזה (לכל ה־DOT / רק לפקע הזו): האריזה של המבלט או של המק״ט, ומה משתנה —
 * סוג קרטון / יח׳ בקרטון, ונתוני המשטח (קרטונים בקומה, קומות, סוג משטח…; בעלים 16.11).
 */
import { useT } from "@/lib/i18n";
import type { PackAsk } from "@/lib/mes/api/dot-defaults";

export function PackAskText({ ask }: { ask: PackAsk }) {
  const { t, server, value } = useT();
  const cartonChanged = ask.from.carton !== ask.to.carton || ask.from.perCarton !== ask.to.perCarton;
  return (
    <>
      <p className="font-bold">
        {ask.source === "item" ? t("pk.itemHasOwn", { item: server(ask.itemLabel) }) : t("pk.dotPack", { dot: ask.dot })}: {t("pk.perCarton", { carton: value(ask.from.carton) || "—", per: ask.from.perCarton || "—" })}
      </p>
      {cartonChanged && ask.diff ? <p>{server(ask.diff)}</p> : null}
      {cartonChanged || !ask.diff ? <p>{t("pk.changeTo", { carton: value(ask.to.carton) || "—", per: ask.to.perCarton || "—" })}</p> : <p>{t("pk.changeLayout", { diff: server(ask.diff) })}</p>}
    </>
  );
}
