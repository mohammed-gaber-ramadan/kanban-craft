// A time zone, found by typing part of its name ("cairo", "new york", "UTC+2").
import { useMemo } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useText } from "@/features/v3/text";
import { zoneChoices, type Choice } from "./formats";

interface Props {
  id: string;
  /** "" follows the device. */
  value: string;
  onChange: (zone: string) => void;
  /** What following the device is called. */
  automatic: string;
  describedBy?: string;
  invalid?: boolean;
}

export function ZonePicker({ id, value, onChange, automatic, describedBy, invalid }: Props) {
  const { tt } = useText();
  const items = useMemo<Choice[]>(() => [{ value: "", label: automatic }, ...zoneChoices(value)], [automatic, value]);
  return (
    <Combobox.Root<Choice>
      items={items}
      value={items.find((z) => z.value === value) ?? items[0]!}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onValueChange={(z) => z && onChange(z.value)}
      autoHighlight
    >
      <Combobox.InputGroup className="relative">
        <Combobox.Input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          className="h-10 w-full min-w-0 rounded-lg border border-input bg-background ps-2.5 pe-11 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm dark:bg-input/30 pointer-coarse:h-11"
          data-testid="time-zone"
        />
        <Combobox.Trigger
          aria-label={tt("profile.zoneList", "Show all time zones")}
          className="absolute inset-y-0 end-0 grid w-10 place-items-center rounded-e-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDownIcon className="size-4" aria-hidden="true" />
        </Combobox.Trigger>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner className="isolate z-50" sideOffset={4}>
          <Combobox.Popup className="max-h-[min(var(--available-height),20rem)] w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
            <Combobox.Empty className="px-2 py-3 text-sm text-muted-foreground empty:hidden">{tt("profile.zoneNone", "No time zone has this in its name. Try the nearest large city.")}</Combobox.Empty>
            <Combobox.List>
              {(z: Choice) => (
                <Combobox.Item
                  key={z.value}
                  value={z}
                  className="relative flex min-h-8 cursor-default items-center rounded-md py-1.5 ps-2 pe-8 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-selected:font-medium pointer-coarse:min-h-11"
                  data-value={z.value}
                >
                  <span className="min-w-0 flex-1 wrap-anywhere">{z.label}</span>
                  <Combobox.ItemIndicator className="absolute end-2 text-primary">
                    <CheckIcon className="size-4" aria-hidden="true" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
