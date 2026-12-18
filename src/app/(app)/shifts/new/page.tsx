import { prisma } from "@/lib/db";
import { activeSiteChoices } from "@/lib/siteChoices";
import { requireStaffPage } from "@/lib/authz";
import { createShift } from "../_actions";
import { NewShiftForm } from "../_components/NewShiftForm";
import { PageHeader } from "@/components/PageHeader";

export const dynamic = "force-dynamic";

export default async function NewShiftPage() {
  await requireStaffPage();
  const [sites, officers, partners] = await Promise.all([
    // With client and partner names, for the site search (lib/siteSearch.ts).
    activeSiteChoices(),
    prisma.user.findMany({
      where: { active: true, role: { in: ["OFFICER", "DISPATCHER"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    // Only partners who can take subcontracted work can hold a shift.
    prisma.partner.findMany({
      where: { active: true, role: { in: ["SUBCONTRACTOR", "BOTH"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="New shift"
        backHref="/shifts"
        backLabel="Shifts"
        subtitle="Static guarding or dog-handler shift with periodic hourly check-ins."
      />

      <NewShiftForm
        action={createShift}
        sites={sites}
        officers={officers}
        partners={partners}
      />
    </div>
  );
}
