// What an imported workspace got and what someone should look at. Shown when an
// import is finished, and later in the workspace's settings.
import { CircleAlertIcon, CircleCheckIcon, DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import type { ImportResult, ImportSummary } from "@/lib/api-imports";
import { saveCsv } from "@/lib/csv";
import { Link } from "@/lib/router";
import { amounts, skipped, warningText } from "./importText";

export function Amounts({ summary }: { summary: ImportSummary }) {
  const { tt, i18n } = useText();
  const n = new Intl.NumberFormat(i18n.language);
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 min-[480px]:grid-cols-3" data-testid="import-amounts">
      {amounts(tt, summary)
        .filter((a) => a.n > 0 || a.key === "boards" || a.key === "cards")
        .map((a) => (
          <div key={a.key} className="flex flex-col" data-amount={a.key}>
            <dt className="text-xs text-muted-foreground">{a.label}</dt>
            <dd className="font-medium tabular-nums">{n.format(a.n)}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Warnings({ summary }: { summary: ImportSummary }) {
  const { tt } = useText();
  return (
    <ul className="grid max-h-56 list-disc gap-1 overflow-y-auto ps-5 text-xs" tabIndex={0} aria-label={tt("import.warnings", "Warnings")} data-testid="import-warnings">
      {summary.warnings.map((w, i) => (
        <li key={i} className="wrap-anywhere">
          <span dir="auto">{warningText(tt, w)}</span>
          {w.count > 1 && ` (${w.count})`}
        </li>
      ))}
      {summary.unsupported.map((u) => (
        <li key={u} className="wrap-anywhere">
          {tt("import.unsupported", "Not known by this version, left out: {{name}}", { name: u })}
        </li>
      ))}
    </ul>
  );
}

/** `onLeave`: a link to a card was chosen, so the window around this can go. */
export function ImportReport({ result, onLeave }: { result: ImportResult; onLeave?: () => void }) {
  const { tt } = useText();
  const s = result.summary;
  const warnings = s.warnings.reduce((n, w) => n + w.count, 0) + s.unsupported.length;
  const left = skipped(s);
  const review = s.unassigned_total + warnings > 0;
  const missing = result.with_files ? s.files.listed - s.files.included : s.files.listed;

  const parts = [tt("import.madeCards", "{{count}} cards were created", { one: "{{count}} card was created", count: s.created["cards"] ?? 0 })];
  if (left > 0) parts.push(tt("import.skipped", "{{count}} entries were left out", { one: "{{count}} entry was left out", count: left }));
  if (s.unassigned_total > 0) parts.push(tt("import.toReview", "{{count}} assignments need your review", { one: "{{count}} assignment needs your review", count: s.unassigned_total }));
  if (warnings > 0) parts.push(tt("import.withWarnings", "{{count}} warnings", { one: "{{count}} warning", count: warnings }));

  const report = () =>
    saveCsv(tt("import.reportFile", "import-report.csv"), [
      [tt("import.reportKind", "What"), tt("import.reportCard", "Card or name"), tt("import.reportDetail", "Detail")],
      ...s.unassigned.map((u) => [tt("import.reportUnassigned", "Not assigned"), u.item ? `${u.card} › ${u.item}` : u.card, u.person]),
      ...s.warnings.map((w) => [tt("import.reportWarning", "Warning"), w.name ?? "", `${warningText(tt, w)}${w.count > 1 ? ` (${w.count})` : ""}`]),
      ...s.unsupported.map((u) => [tt("import.reportUnknown", "Not known, left out"), u, ""]),
    ]);

  return (
    <div className="grid gap-3 text-sm" data-testid="import-report">
      <p className="flex items-start gap-2 font-medium" data-testid="import-sentence">
        {review || left > 0 ? (
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
        ) : (
          <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-800 dark:text-emerald-300" aria-hidden="true" />
        )}
        <span>
          {review || left > 0 ? tt("import.doneReview", "Import finished, with something to look at.") : tt("import.done", "Import completed.")} {parts.join(", ")}.
        </span>
      </p>
      <Amounts summary={s} />
      {missing > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="import-missing">
          {tt("import.filesMissing", "{{count}} uploaded files weren't included. Their names are on the cards, without something to open.", {
            one: "{{count}} uploaded file wasn't included. Its name is on the card, without something to open.",
            count: missing,
          })}
        </p>
      )}
      {(s.created["automations"] ?? 0) > 0 && (
        <p className="text-xs text-muted-foreground">{tt("import.automationsOff", "Automations came in turned off. Look at each one before you turn it on.")}</p>
      )}
      {s.unassigned_total > 0 && (
        <details data-testid="import-unassigned">
          <summary className="cursor-pointer font-medium pointer-coarse:py-2">
            {tt("import.unassigned", "Not assigned to anyone yet")} ({s.unassigned_total})
          </summary>
          <p className="mt-1 text-xs text-muted-foreground">{tt("import.unassignedHint", "These people aren't members here. Invite them, or assign the work to someone else.")}</p>
          <ul className="mt-2 grid max-h-56 gap-1 overflow-y-auto text-xs" tabIndex={0} aria-label={tt("import.unassigned", "Not assigned to anyone yet")}>
            {s.unassigned.map((u, i) => (
              <li key={i} className="wrap-anywhere">
                <Link to={`/w/${result.workspace_id}/b/${u.board_id}/c/${u.card_id}`} className="underline underline-offset-2" onClick={onLeave}>
                  <span dir="auto">{u.card}</span>
                </Link>
                {u.item && <span dir="auto"> › {u.item}</span>} <span className="text-muted-foreground">· {u.person}</span>
              </li>
            ))}
            {s.unassigned_total > s.unassigned.length && <li className="text-muted-foreground">{tt("import.andMore", "and {{count}} more", { count: s.unassigned_total - s.unassigned.length })}</li>}
          </ul>
        </details>
      )}
      {warnings > 0 && (
        <details data-testid="import-warnings-box">
          <summary className="cursor-pointer font-medium pointer-coarse:py-2">
            {tt("import.warnings", "Warnings")} ({warnings})
          </summary>
          <div className="mt-2">
            <Warnings summary={s} />
          </div>
        </details>
      )}
      {(review || left > 0) && (
        <Button variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={report} data-testid="import-report-file">
          <DownloadIcon aria-hidden="true" />
          {tt("import.report", "Download the list")}
        </Button>
      )}
    </div>
  );
}
