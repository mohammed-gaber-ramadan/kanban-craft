import "@/lib/i18n-extra";
// Phone/tablet navigation sheet, loaded on first use.
import { useTranslation } from "react-i18next";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Logo } from "@/components/Logo";
import { WorkspaceNav } from "./WorkspaceNav";

export default function MobileNav({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { i18n } = useTranslation();
  const rtl = i18n.dir() === "rtl" || document.documentElement.dir === "rtl";
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={rtl ? "right" : "left"} className="w-72 gap-6 overflow-y-auto bg-rail px-3 py-4">
        <SheetTitle className="px-2">
          <Logo />
        </SheetTitle>
        <WorkspaceNav onNavigate={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}
