import "@/lib/i18n-extra";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { lazy, Suspense, useState } from "react";
import { CircleUserRoundIcon, LifeBuoyIcon, LogOutIcon, PaletteIcon, PlugZapIcon, ServerCogIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, type InstanceState, type User } from "@/lib/api";
import { forget, keys, useInstance } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { navigate } from "@/lib/router";
import { useTheme, type ThemePreference } from "@/lib/theme";
import { setLanguage, type AppLanguage } from "@/lib/i18n";
import { AccountTriggerContent } from "./AccountButton";

const ThemeDialog = lazy(() => import("@/features/v3/ThemeDialog"));

/** The full account menu, loaded on first use (see AccountButton.tsx). */
export default function AccountMenuContent({ user, defaultOpen = false }: { user: User; defaultOpen?: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { preference, setPreference } = useTheme();
  const [themeOpen, setThemeOpen] = useState(false);
  const instance = useInstance();
  const language: AppLanguage = i18n.language === "en-XA" ? "pseudo" : "en";

  async function signOut() {
    try {
      await api.signOut();
    } finally {
      forget(qc);
    }
  }

  async function toggleRegistration(open: boolean) {
    try {
      const state = await api.setOpenRegistration(open);
      // Merge: an answer without the server's version must not look like an old server.
      qc.setQueryData<InstanceState>(keys.instance, (known) => ({ ...known, ...state }));
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  return (
    <>
    {themeOpen && (
      <Suspense fallback={null}>
        <ThemeDialog onClose={() => setThemeOpen(false)} />
      </Suspense>
    )}
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger render={<Button variant="ghost" className="h-10 gap-2 px-1.5" />}>
        <AccountTriggerContent user={user} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block truncate font-medium text-foreground" dir="auto">
              {user.display_name}
            </span>
            <span className="block truncate text-xs font-normal" dir="ltr">
              {user.email}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuItem onClick={() => navigate("/account")} data-testid="open-account">
          <CircleUserRoundIcon aria-hidden="true" />
          {t("v3.account.title", { defaultValue: "My account" })}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("shell.theme")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={preference} onValueChange={(v) => setPreference(v as ThemePreference)}>
            <DropdownMenuRadioItem value="system">{t("shell.themeSystem")}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="light">{t("shell.themeLight")}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">{t("shell.themeDark")}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuItem onClick={() => setThemeOpen(true)} data-testid="open-appearance">
            <PaletteIcon aria-hidden="true" />
            {t("v3.theme.more", { defaultValue: "Themes…" })}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("shell.language")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={language} onValueChange={(v) => setLanguage(v as AppLanguage)}>
            <DropdownMenuRadioItem value="en">{t("shell.languageEnglish")}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="pseudo">{t("shell.languagePseudo")}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {user.is_instance_admin && instance.data && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("shell.admin")}</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={instance.data.open_registration}
                onCheckedChange={(checked) => void toggleRegistration(Boolean(checked))}
              >
                <span className="flex flex-col">
                  <span>{t("shell.openRegistration")}</span>
                  <span className="text-xs text-muted-foreground">
                    {instance.data.open_registration ? t("shell.registrationOpen") : t("shell.registrationClosed")}
                  </span>
                </span>
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem onClick={() => navigate("/admin")} data-testid="open-admin">
                <ServerCogIcon aria-hidden="true" />
                {t("v3.admin.title", { defaultValue: "Instance administration" })}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate("/integrations")} data-testid="open-integrations">
          <PlugZapIcon aria-hidden="true" />
          {t("v3.dev.title", { defaultValue: "Developer integrations" })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/help")} data-testid="open-help">
          <LifeBuoyIcon aria-hidden="true" />
          {t("shell.help")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void signOut()}>
          <LogOutIcon aria-hidden="true" />
          {t("auth.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    </>
  );
}
