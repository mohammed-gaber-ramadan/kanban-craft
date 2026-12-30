// The button on every board that opens Crafty.
import "@/lib/i18n-extra";
import { useText } from "@/features/v3/text";
import { cn } from "@/lib/utils";
import { Face, GLOW } from "./Face";

export default function AskCrafty({ onOpen }: { onOpen: () => void }) {
  const { tt } = useText();
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        GLOW,
        "fixed end-4 bottom-4 z-30 flex h-12 animate-in items-center gap-2 rounded-full ps-1.5 pe-1.5 font-semibold shadow-lg shadow-violet-900/30 outline-none fade-in zoom-in-90 hover:brightness-110 focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:pe-4 motion-reduce:animate-none print:hidden",
      )}
      data-testid="ask-crafty"
    >
      <span className="grid size-9 place-items-center rounded-full bg-white">
        <Face className="size-8" />
      </span>
      <span className="text-sm max-sm:sr-only">{tt("agent.launch", "Ask Crafty")}</span>
    </button>
  );
}
