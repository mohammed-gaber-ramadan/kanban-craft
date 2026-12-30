// Shared select (shadcn/ui pattern on Base UI Select), replacing native
// <select> elements so dropdowns follow the design system: themed trigger and
// popup, hover/selected states, check mark, keyboard support (arrows, Home/End,
// type-ahead, Escape), RTL via logical properties. The popup is rendered in a
// portal with collision-aware positioning, so it is never clipped by dialogs or
// side panels. The menu grows past its trigger when an option is long, up to the
// room in the window, and wraps what still doesn't fit; the trigger keeps its size.
import "@/lib/i18n-extra"
import * as React from "react"
import { Select as SelectPrimitive } from "@base-ui/react/select"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

function Select<Value>(props: SelectPrimitive.Root.Props<Value>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: SelectPrimitive.Trigger.Props & { size?: "sm" | "default" }) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 text-start text-sm whitespace-nowrap transition-colors outline-none select-none hover:bg-muted/60 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive data-popup-open:border-ring data-[size=default]:h-9 data-[size=sm]:h-8 dark:bg-input/30 dark:hover:bg-input/50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon className={props.style ? "opacity-80" : "text-muted-foreground"}>
        <ChevronDownIcon className="size-4" aria-hidden="true" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return <SelectPrimitive.Value data-slot="select-value" className={cn("min-w-0 flex-1 truncate", className)} {...props} />
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<SelectPrimitive.Positioner.Props, "side" | "sideOffset" | "align">) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        className="isolate z-50 outline-none"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignItemWithTrigger={false}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            "z-50 max-h-(--available-height) w-max max-w-[min(var(--available-width),36rem)] min-w-[max(var(--anchor-width),9rem)] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className
          )}
          {...props}
        >
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  )
}

function SelectItem({ className, children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex min-h-8 w-full cursor-default items-center gap-2 rounded-md py-1.5 ps-2 pe-8 text-sm outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-selected:font-medium",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="min-w-0 flex-1 wrap-anywhere">{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute end-2 flex size-4 items-center justify-center text-primary">
        <CheckIcon className="size-4" aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

export interface SelectOption {
  value: string
  label: string
  /** A colour shown as a dot before the label. */
  dot?: string
}

function Dot({ color }: { color?: string }) {
  if (!color) return null
  return <span className="me-2 inline-block size-3 shrink-0 rounded-full align-[-1px] ring-1 ring-foreground/15" style={{ background: color }} aria-hidden="true" />
}

interface SelectFieldProps {
  /** Pair with `<label htmlFor={id}>`; without a visible label, give an `aria-label` or `aria-labelledby`. */
  id?: string
  value: string
  options: SelectOption[]
  onValueChange: (value: string) => void
  /** Shown while no option is chosen. With `value=""` and no `""` option, the select works as an action: every choice fires. */
  placeholder?: string
  disabled?: boolean
  /** Can't be changed for now (such as while saving), but keeps keyboard focus. */
  readOnly?: boolean
  size?: "sm" | "default"
  className?: string
  style?: React.CSSProperties
  "aria-label"?: string
  "aria-labelledby"?: string
  "data-testid"?: string
}

/** A complete select. The trigger is a button with role "combobox", named by its label. */
function SelectField({ id, value, options, onValueChange, placeholder, disabled, readOnly, size, className, style, ...rest }: SelectFieldProps) {
  const { t } = useTranslation()
  const current = options.find((o) => o.value === value)
  return (
    <Select<string>
      value={current ? value : null}
      disabled={disabled}
      readOnly={readOnly}
      onValueChange={(v) => {
        if (v !== null) onValueChange(v)
      }}
    >
      <SelectTrigger
        id={id}
        size={size}
        className={className}
        style={style}
        // The full text of a choice that may be cut short in a narrow trigger.
        title={current && current.label.length > 20 ? current.label : undefined}
        {...rest}
      >
        <SelectValue>
          <Dot color={current?.dot} />
          <span dir="auto">{current ? current.label : placeholder}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} label={o.label} data-value={o.value}>
            <Dot color={o.dot} />
            <span dir="auto">{o.label}</span>
          </SelectItem>
        ))}
        {options.length === 0 && (
          <SelectItem value="" disabled>
            {t("v3.select.empty", { defaultValue: "Nothing to choose from" })}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  )
}

export { Select, SelectContent, SelectField, SelectItem, SelectTrigger, SelectValue }
