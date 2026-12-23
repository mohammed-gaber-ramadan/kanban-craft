import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ServerOffIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Logo } from "@/components/Logo";

/** Shown when the API is unreachable, e.g. the static build opened without the server. */
export function OfflinePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return (
    <main id="main" className="board-canvas grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Logo className="text-xl" />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="flex items-center gap-2 text-lg font-semibold">
                <ServerOffIcon className="size-5 text-muted-foreground" aria-hidden="true" />
                {t("offline.title")}
              </h1>
            </CardTitle>
            <CardDescription>{t("offline.body")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <code className="rounded-md bg-muted px-3 py-2 text-xs" dir="ltr">
              {t("offline.hint")}
            </code>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void qc.invalidateQueries()}>{t("offline.retry")}</Button>
              <a className={buttonVariants({ variant: "outline" })} href="./docs/index.html">
                {t("offline.docs")}
              </a>
            </div>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
