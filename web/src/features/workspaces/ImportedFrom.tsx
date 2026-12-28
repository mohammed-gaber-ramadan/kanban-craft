// For the owner and admins of an imported workspace: where it came from, and
// the result of the import with what still needs a look.
import { useQuery } from "@tanstack/react-query";
import { Separator } from "@/components/ui/separator";
import { ImportReport } from "@/features/import/ImportReport";
import { useText } from "@/features/v3/text";
import { imports } from "@/lib/api-imports";
import { formatDate } from "@/lib/i18n";

export default function ImportedFrom({ workspaceId }: { workspaceId: string }) {
  const { tt } = useText();
  const { data } = useQuery({ queryKey: ["workspace-import", workspaceId], queryFn: () => imports.record(workspaceId), staleTime: 60_000 });
  if (!data) return null;
  return (
    <>
      <Separator />
      <details className="grid gap-3 text-sm" data-testid="imported-from">
        <summary className="cursor-pointer font-semibold pointer-coarse:py-2">{tt("import.fromTitle", "Imported on {{date}}", { date: formatDate(data.created_at) })}</summary>
        <p className="my-2 text-xs text-muted-foreground wrap-anywhere">
          {tt("import.fromFile", "From {{file}}, an export of “{{workspace}}”.", { file: data.file_name, workspace: data.source.workspace })}
        </p>
        <ImportReport result={data.result} />
      </details>
    </>
  );
}
