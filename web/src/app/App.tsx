import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { matchPath, ParamsProvider, usePath } from "@/lib/router";
import { useTranslation } from "react-i18next";
import { ThemeProvider } from "@/lib/theme";
import { ApiError, NetworkError, REQUIRED_API_VERSION, type InstanceState } from "@/lib/api";
import { setFormats } from "@/lib/dates";
import { realtime } from "@/lib/realtime";
import { forget, keys, useInstance, useMe } from "./queries";
import { OfflinePage } from "@/features/auth/OfflinePage";
import { AppShell } from "@/features/shell/AppShell";

// Route-level code splitting: each page loads only when first visited.
const AuthPage = lazy(() => import("@/features/auth/AuthPage").then((m) => ({ default: m.AuthPage })));
const WorkspacePage = lazy(() => import("@/features/workspaces/WorkspacePage"));
const DashboardPage = lazy(() => import("@/features/home/DashboardPage"));
const MyWorkPage = lazy(() => import("@/features/home/MyWorkPage"));
const BoardPage = lazy(() => import("@/features/board/BoardPage"));
const MembersPage = lazy(() => import("@/features/members/MembersPage"));
// Messages are extra: without them (the file didn't arrive) the app still works.
const Toaster = lazy(() => import("@/components/ui/sonner").catch(() => ({ default: () => <></> })));
const MorePages = lazy(() => import("./MorePages"));

function Splash() {
  const { t } = useTranslation();
  return (
    <div className="board-canvas grid min-h-dvh place-items-center" role="status" aria-live="polite">
      <span className="text-sm text-muted-foreground">{t("app.loading")}</span>
    </div>
  );
}

function PageFallback() {
  const { t } = useTranslation();
  return (
    <div className="grid flex-1 place-items-center p-6" role="status" aria-live="polite">
      <span className="text-sm text-muted-foreground">{t("app.loading")}</span>
    </div>
  );
}

/**
 * Shown when this web app is newer than the running server: the launcher only
 * rebuilds the server when it starts, so a copy left running keeps the old one.
 */
function UpdateBanner({ instance }: { instance: InstanceState | undefined }) {
  const { t } = useTranslation();
  if (!instance || (instance.api_version ?? 1) >= REQUIRED_API_VERSION) return null;
  return (
    <div
      role="alert"
      data-testid="update-banner"
      className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-2xl rounded-lg border border-amber/40 bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lifted"
    >
      <p className="font-medium">{t("app.updatePendingTitle")}</p>
      <p className="mt-0.5 text-muted-foreground">{t("app.updatePending")}</p>
    </div>
  );
}

/** Path → page. The rest, and unknown paths: MorePages. */
function Routes() {
  const path = usePath();
  const previous = useRef(path);

  // Route accessibility: after navigating to another page (not when only the
  // card panel opens or closes), move focus to the main region so keyboard and
  // screen-reader users start at the new content.
  useEffect(() => {
    // Ignore the card panel and the board's view settings (after "?").
    const strip = (p: string) => p.split("?")[0]!.replace(/\/c\/[^/]+$/, "");
    if (strip(previous.current) !== strip(path)) document.getElementById("main")?.focus({ preventScroll: true });
    previous.current = path;
  }, [path]);

  const board = matchPath("/w/:workspaceId/b/:boardId/c/:cardId", path) ?? matchPath("/w/:workspaceId/b/:boardId", path);
  if (board) {
    // Same element type and key with or without the card: the board stays mounted
    // (scroll position and drag state kept) while the card panel opens on top.
    return (
      <ParamsProvider params={board}>
        <BoardPage key={board.boardId} />
      </ParamsProvider>
    );
  }
  const members = matchPath("/w/:workspaceId/members", path);
  if (members) {
    return (
      <ParamsProvider params={members}>
        <MembersPage key={members.workspaceId} />
      </ParamsProvider>
    );
  }
  const ws = matchPath("/w/:workspaceId", path);
  if (ws) {
    return (
      <ParamsProvider params={ws}>
        <WorkspacePage key={ws.workspaceId} />
      </ParamsProvider>
    );
  }
  const bare = path.split("?")[0];
  if (bare === "/my-work") return <MyWorkPage />;
  if (bare === "/") return <DashboardPage />;
  return <MorePages path={path} signedIn />;
}

/** Authentication gate: offline → sign-in / setup → application shell. */
function Root() {
  const path = usePath();
  const instance = useInstance();
  const me = useMe();
  const offline = instance.error instanceof NetworkError || me.error instanceof NetworkError;
  if (offline) return <OfflinePage />;
  if (instance.isPending || me.isPending) return <Splash />;
  setFormats(me.data);
  // The guide is open to everyone; a reset link also works while signed in.
  if (/^\/(forgot|reset)-password/.test(path) || (!me.data && /^\/help\b/.test(path)))
    return (
      <Suspense fallback={<Splash />}>
        <MorePages path={path} signedIn={false} />
      </Suspense>
    );
  if (!me.data) {
    // A signed-out visitor keeps the requested address: after signing in, the
    // same page (board, card...) opens.
    return instance.data ? (
      <Suspense fallback={<Splash />}>
        <AuthPage instance={instance.data} />
      </Suspense>
    ) : (
      <OfflinePage />
    );
  }
  return (
    <AppShell user={me.data}>
      <Suspense fallback={<PageFallback />}>
        <Routes />
      </Suspense>
      <UpdateBanner instance={instance.data} />
    </AppShell>
  );
}

export function App() {
  const queryClient = useMemo(() => {
    const client: QueryClient = new QueryClient({
      // A request rejected as unauthenticated means the session ended: back to sign-in.
      queryCache: new QueryCache({
        onError: (err) => {
          if (err instanceof ApiError && err.status === 401) forget(client);
        },
      }),
      defaultOptions: {
        queries: {
          refetchOnWindowFocus: false,
          retry: (count, err) => !(err instanceof ApiError) && !(err instanceof NetworkError) && count < 2,
        },
      },
    });
    // Signed out from another device: said at once, over the live connection. A
    // new password also ends the session of this browser's other tabs, which
    // share its new one; so ask first.
    const check = async () => {
      await client.refetchQueries({ queryKey: keys.me });
      if (client.getQueryData(keys.me)) realtime.start();
      else forget(client);
    };
    realtime.on((m) => m.type === "signed_out" && setTimeout(check, 400));
    return client;
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Root />
        <Suspense fallback={null}>
          <Toaster position="bottom-center" richColors closeButton />
        </Suspense>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
