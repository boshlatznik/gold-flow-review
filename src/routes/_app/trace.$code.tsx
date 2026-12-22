import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { moveText } from "@/components/job-moves";
import { Note, Shell } from "@/components/mes-ui";
import { traceBox, type BoxTrace } from "@/lib/mes/box-api";
import { heNum } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";
import { fmtDateTime } from "@/lib/mes/rules/dates";

export const Route = createFileRoute("/_app/trace/$code")({
  component: TracePage,
});

function TracePage() {
  const { t, server } = useT();
  const { code } = Route.useParams();
  const [view, setView] = useState<BoxTrace | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void traceBox({ data: code }).then((res) => {
      if (!res.ok) setError(server(res.error));
      else setView(res.data);
    });
  }, [code, server]);

  const box = view?.box;

  return (
    <Shell title={box ? t("tr.boxOf", { no: box.boxNo, count: box.boxCount }) : t("tr.box")} backTo="/centers">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3 p-3">
        <Note text={error} />
        {box ? (
          <section className="rounded-xl border border-line bg-card p-4">
            <p className="font-mono text-sm tracking-widest">{box.code}</p>
            <h2 className="mt-1 text-xl font-bold">{t("jc.job", { no: box.woNo })}</h2>
            <p className="text-sm text-muted">
              {box.customer} · {server(box.itemCode)} · {server(box.description)}
            </p>
            <p className="mt-2 text-sm">
              {t("tr.inBox", { qty: heNum(box.qty), center: server(box.center), date: box.date })}
            </p>
            <p className="mt-2 text-sm text-muted">{t("tr.moves")}</p>
          </section>
        ) : null}
        <ol className="grid gap-2">
          {view?.movements.map((move, index) => (
            <li key={move.id} className="rounded-xl border border-line bg-card px-3 py-2 text-sm">
              <span className="font-semibold">{index + 1}. </span>
              {moveText(server, move.summary)}
              <span className="mt-1 block text-xs text-muted">
                {move.actor} · {fmtDateTime(move.at)}
              </span>
            </li>
          ))}
        </ol>
        {view ? (
          <Link to="/lookup" className="text-sm font-semibold text-action-ink">
            {t("tr.fullLookup")}
          </Link>
        ) : null}
      </div>
    </Shell>
  );
}
