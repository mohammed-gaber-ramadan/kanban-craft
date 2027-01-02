// The small square that stands for a workspace: its logo, icon or initials.
import { brandStyle } from "@/lib/brand";
import type { Place } from "@/lib/api-ai";

export function WorkspaceMark({ place: p }: { place: Pick<Place, "id" | "name" | "theme" | "logo_version"> }) {
  const brand = brandStyle(p.theme ?? undefined);
  return (
    <span aria-hidden="true" style={brand.style} {...brand.attrs} className="app-ws-mark grid size-7 shrink-0 place-items-center overflow-hidden rounded-md bg-primary/12 text-xs font-semibold text-primary dark:text-foreground">
      {p.logo_version ? (
        <img src={`/api/workspaces/${p.id}/logo?v=${p.logo_version}`} alt="" className="size-full object-cover" />
      ) : (
        p.theme?.icon ||
        p.name
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]!.toUpperCase())
          .join("")
      )}
    </span>
  );
}
