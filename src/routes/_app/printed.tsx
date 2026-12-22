import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { DataTable, Note, Shell } from "@/components/mes-ui";
import { printedList, type SearchHit } from "@/lib/mes/api";
import { heNum, WO_STATUS } from "@/lib/mes/catalog";
import { dueLabel } from "@/lib/mes/rules/due-waiting";

export const Route = createFileRoute("/_app/printed")({
  component: PrintedPage,
});

function PrintedPage() {
  const [rows, setRows] = useState<SearchHit[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    printedList()
      .then((res) => {
        if (!live) return;
        if (!res.ok) setError(res.error);
        else setRows(res.data);
      })
      .catch(() => {
        if (live) setError("לא הצלחתי לטעון את הרשימה");
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <Shell title="רשימת מודפסות" backTo="/floor" hint="פקעות ששלב ההדפסה שלהן כבר נסגר.">
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error} />
        <DataTable>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="px-2 py-2 text-right">פקע</th>
              <th className="px-2 py-2 text-right">סטטוס</th>
              <th className="px-2 py-2 text-right">לקוח</th>
              <th className="px-2 py-2 text-right">מקט</th>
              <th className="px-2 py-2 text-right">תיאור</th>
              <th className="px-2 py-2 text-right">כמות</th>
              <th className="px-2 py-2 text-right">נדרש</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="even:bg-paper">
                <td className="px-2 py-2">
                  <Link to="/sheet/$woId" params={{ woId: row.id }} className="font-semibold text-action-ink">
                    {row.woNo}
                  </Link>
                </td>
                <td className="px-2 py-2">{WO_STATUS[row.status] ?? row.status}</td>
                <td className="px-2 py-2">{row.customer}</td>
                <td className="px-2 py-2">{row.itemCode}</td>
                <td className="px-2 py-2">{row.description}</td>
                <td className="px-2 py-2">{heNum(row.qty)}</td>
                <td className="px-2 py-2">{dueLabel(row.dueDate, row.dueWaiting)}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
        {rows.length === 0 && !error ? (
          <p className="text-sm text-muted">עדיין אין פקעות שסיימו הדפסה.</p>
        ) : null}
      </div>
    </Shell>
  );
}
