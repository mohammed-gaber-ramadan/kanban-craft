import { cn } from "@/lib/utils";

interface Props {
  name: string;
  /** What the person chose, as the server writes it: "colour/INITIALS", either may be empty. */
  avatar?: string | null;
  className?: string;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("");

/** A person's initials in a circle (decorative: the name is always beside it). Colours: index.css. */
export function Avatar({ name, avatar, className }: Props) {
  const [color, letters] = (avatar ?? "").split("/");
  return (
    <span
      aria-hidden="true"
      dir="auto"
      data-avatar={color || undefined}
      className={cn("grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground", className)}
    >
      {letters || initials(name) || "?"}
    </span>
  );
}
