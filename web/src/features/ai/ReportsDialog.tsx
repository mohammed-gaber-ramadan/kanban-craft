// Reports to copy, counted and written by Kanban Craft itself.
import "@/lib/i18n-extra";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/app/queries";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Failed } from "@/features/account/parts";
import { asText, OWN, PLAIN_REPORTS, write, type PlainReport } from "@/features/home/reports";
import { scopeText } from "@/features/home/words";
import { useText } from "@/features/v3/text";
import { across, type Scope } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import { useReportNames } from "./acrossTopics";
import { Copy } from "./Said";

export function ReportsDialog({ scope: chosen, onClose }: { scope: Scope; onClose: () => void }) {
  const { tt } = useText();
  const me = useMe().data?.id;
  const tz = userZone();
  const [kind, setKind] = useState<PlainReport>(chosen.mine ? "briefing" : "weekly");
  const names: Record<PlainReport, string> = { ...useReportNames(), briefing: tt("report.briefing", "Daily briefing"), workload: tt("report.workload", "Workload") };
  const own = OWN.includes(kind);
  const scope = useMemo(() => (own ? { ...chosen, mine: true } : chosen), [chosen, own]);
  const query = useQuery({ queryKey: ["overview", me, tz, scope], queryFn: () => across.overview(tz, scope), staleTime: 30_000, gcTime: 0 });
  const report = query.data && query.data.user_id === me ? write(tt, kind, names[kind], query.data, scope) : undefined;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl" data-testid="reports">
        <DialogHeader>
          <DialogTitle>{tt("report.title", "Reports")}</DialogTitle>
          <DialogDescription>{tt("report.about", "Counted and written by Kanban Craft, without AI. Nothing is sent anywhere.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <SelectField
            className="w-full sm:w-60 pointer-coarse:h-11"
            aria-label={tt("report.which", "Report")}
            value={kind}
            onValueChange={(v) => setKind(v as PlainReport)}
            options={PLAIN_REPORTS.map((r) => ({ value: r, label: names[r] }))}
            data-testid="reports-kind"
          />
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">{tt("scope.label", "Scope: {{scope}}", { scope: scopeText(tt, scope, query.data?.places) })}</span>
          {report && <Copy key={kind} text={asText(report)} />}
        </div>
        <Body key={kind}>
          {query.error ? (
            <Failed error={query.error} onRetry={() => void query.refetch()} />
          ) : !report ? (
            <Skeleton className="h-48" />
          ) : (
            <article className="grid gap-4 text-sm wrap-anywhere" data-testid="report-text">
              <header>
                <h3 className="text-base font-semibold">{report.title}</h3>
                {report.about.map((x) => (
                  <p key={x} className="text-xs text-muted-foreground" dir="auto">
                    {x}
                  </p>
                ))}
              </header>
              {report.sections.map((s) => (
                <section key={s.title} className="grid gap-1">
                  <h4 className="font-semibold" dir="auto">
                    {s.title}
                  </h4>
                  {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
                  {s.lines.length > 0 ? (
                    <ul className="grid list-disc gap-0.5 ps-5">
                      {s.lines.map((l, i) => (
                        <li key={i} dir="auto">
                          {l}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">{s.none}</p>
                  )}
                </section>
              ))}
            </article>
          )}
        </Body>
      </DialogContent>
    </Dialog>
  );
}

/** Scrolls by itself, from the top for every report. */
function Body({ children }: { children: React.ReactNode }) {
  const { tt } = useText();
  const [at, setAt] = useState<HTMLDivElement | null>(null);
  useEffect(() => void at?.scrollTo(0, 0), [at]);
  return (
    <div ref={setAt} tabIndex={0} role="region" aria-label={tt("report.text", "The report")} className="min-h-0 flex-1 overflow-y-auto rounded-lg border bg-card p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </div>
  );
}
