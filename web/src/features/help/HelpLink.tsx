// "Help" beside something that needs explaining. It opens the article in a new
// tab, so that nothing half-entered is lost.
import { CircleQuestionMarkIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import { cn } from "@/lib/utils";

/** `to` is an article, or an article and a heading: `automation?at=limits`. */
export function HelpLink({ to, about, className }: { to: string; about: string; className?: string }) {
  const { tt } = useText();
  return (
    <a
      href={`#/help/${to}`}
      target="_blank"
      rel="noopener"
      className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0 text-muted-foreground pointer-coarse:h-11", className)}
      data-testid="help-link"
    >
      <CircleQuestionMarkIcon aria-hidden="true" />
      {tt("help.link", "Help")}
      <span className="sr-only">
        : {about} {tt("help.newTab", "(opens in a new tab)")}
      </span>
    </a>
  );
}
