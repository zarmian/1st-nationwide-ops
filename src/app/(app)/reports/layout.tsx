import { ReportsNav } from "./_components/ReportsNav";

/**
 * Reports section shell: the tabs (daily report, weekly site report) above
 * each reports page. Each page still checks its visitor itself.
 */
export default function ReportsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-5 border-b border-slate-200/70 pb-2">
        <ReportsNav />
      </div>
      {children}
    </div>
  );
}
