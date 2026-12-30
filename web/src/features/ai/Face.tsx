// Crafty's name, colours and face: a small board that looks back at you.
import { useId } from "react";
import { cn } from "@/lib/utils";

export const NAME = "Crafty";
/** White text on it is readable everywhere (at least 5.7:1), in every theme. */
export const GLOW = "bg-linear-to-br from-[#4453c7] via-[#7c3aed] to-[#a21caf] text-white";

export function Face({ className, busy }: { className?: string; busy?: boolean }) {
  const id = useId();
  return (
    <svg viewBox="0 0 40 40" className={cn("crafty size-9 shrink-0", className)} data-busy={busy} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4453c7" />
          <stop offset=".55" stopColor="#7c3aed" />
          <stop offset="1" stopColor="#c026d3" />
        </linearGradient>
      </defs>
      <rect x="4" y="7" width="29" height="29" rx="9.5" fill={`url(#${id})`} />
      <rect x="9" y="13.5" width="19" height="14.5" rx="6.5" fill="#fff" />
      <g className="crafty-eyes" fill="#3b2a8c">
        <rect x="13.2" y="18" width="3.4" height="5.6" rx="1.7" />
        <rect x="20.4" y="18" width="3.4" height="5.6" rx="1.7" />
      </g>
      <path d="M13 31.8h5m2.5 0h3.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" opacity=".75" />
      <path className="crafty-spark" d="M33 1.5c.6 3.4 1.6 4.4 5 5-3.4.6-4.4 1.6-5 5-.6-3.4-1.6-4.4-5-5 3.4-.6 4.4-1.6 5-5Z" fill="#f5a524" />
    </svg>
  );
}
