// Popover (shadcn/ui pattern on Base UI Popover): a titled floating panel with a
// close button, rendered in a portal with collision-aware positioning. Used by
// the card's properties and sections (members, labels, dates, checklist items, attachments).
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { unlessMoved } from "@/lib/focus";
import { cn } from "@/lib/utils";

function Popover(props: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger(props: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  children,
  title,
  hideTitle = false,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  anchor,
  finalFocus,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<PopoverPrimitive.Positioner.Props, "side" | "align" | "sideOffset" | "anchor"> & {
    title: string;
    /** A short menu needs no heading: the title is only read aloud, and a choice, Escape or a click outside closes it. */
    hideTitle?: boolean;
  }) {
  const { t } = useTranslation();
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner className="isolate z-50 outline-none" side={side} align={align} sideOffset={sideOffset} anchor={anchor}>
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "z-50 grid max-h-(--available-height) w-80 grid-cols-1 max-w-[calc(100vw-1rem)] origin-(--transform-origin) gap-3 overflow-y-auto rounded-xl bg-popover p-3 text-popover-foreground shadow-lifted ring-1 ring-foreground/10 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          finalFocus={unlessMoved(finalFocus)}
          {...props}
        >
          {hideTitle ? (
            <PopoverPrimitive.Title className="sr-only">{title}</PopoverPrimitive.Title>
          ) : (
            <div className="relative flex items-center justify-center">
              <PopoverPrimitive.Title className="text-sm font-semibold">{title}</PopoverPrimitive.Title>
              <PopoverPrimitive.Close
                className="absolute end-0 grid size-8 place-items-center pointer-coarse:-end-1.5 pointer-coarse:size-11 rounded-md text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={t("app.close")}
              >
                <XIcon className="size-4" aria-hidden="true" />
              </PopoverPrimitive.Close>
            </div>
          )}
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverContent, PopoverTrigger };
