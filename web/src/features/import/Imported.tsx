// Comments and history of an imported workspace keep the name they had, without
// belonging to anyone's account here. This says so beside the name.
import { useText } from "@/features/v3/text";
import { isImported } from "./isImported";

export function Imported({ id, name }: { id: string | null; name: string | null }) {
  const { tt } = useText();
  if (!isImported(id, name)) return null;
  return (
    <span className="text-xs text-muted-foreground" title={tt("import.markerHint", "The name comes from an imported workspace. It isn't an account here.")} data-testid="imported">
      ({tt("import.marker", "imported")})
    </span>
  );
}
