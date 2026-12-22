import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Shell, useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";

export const Route = createFileRoute("/_app/centers/$centerId")({
  component: MachinePickPage,
});

function MachinePickPage() {
  const { centerId } = Route.useParams();
  const navigate = useNavigate();
  const profile = useProfile();
  const { t, center: centerLabel } = useT();
  const machines = profile.machines.filter((m) => m.centerId === centerId);
  const only = machines.length === 1 ? machines[0].id : "";

  useEffect(() => {
    if (machines.length > 1) return;
    void navigate({
      to: "/queue/$centerId",
      params: { centerId },
      search: { machineId: only },
      replace: true,
    });
  }, [centerId, machines.length, navigate, only]);

  function choose(machineId: string) {
    void navigate({
      to: "/queue/$centerId",
      params: { centerId },
      search: { machineId },
    });
  }

  return (
    <Shell
      title={t("pick.title", { center: centerLabel(centerId) })}
      backTo="/centers"
      hint={t("pick.hint")}
    >
      <div className="mx-auto grid w-full max-w-3xl flex-1 content-start gap-2 p-3">
        {machines.length === 0 ? (
          <p className="text-sm text-muted">{t("pick.empty")}</p>
        ) : null}
        {machines.map((machine) => (
          <button
            key={machine.id}
            type="button"
            onClick={() => choose(machine.id)}
            className="min-h-24 rounded-xl border border-line bg-card px-4 text-start text-xl font-bold active:bg-action/10"
          >
            {machine.name}
          </button>
        ))}
      </div>
    </Shell>
  );
}
