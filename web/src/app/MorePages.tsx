// Pages opened now and then. Which file belongs to which of them is only
// loaded with the first one, so that opening a board stays quick.
import { lazy } from "react";
import { matchPath, Navigate, ParamsProvider } from "@/lib/router";

const IntegrationsPage = lazy(() => import("@/features/integrations/IntegrationsPage"));
const AuthorizePage = lazy(() => import("@/features/integrations/AuthorizePage"));
const InvitePage = lazy(() => import("@/features/members/InvitePage"));
const HelpPage = lazy(() => import("@/features/help/HelpPage"));
const HelpSignedOut = lazy(() => import("@/features/help/HelpSignedOut"));
const AccountPage = lazy(() => import("@/features/account/AccountPage"));
const InstallationPage = lazy(() => import("@/features/account/InstallationPage"));
const RecoveryPage = lazy(() => import("@/features/auth/RecoveryPage"));

export default function MorePages({ path, signedIn }: { path: string; signedIn: boolean }) {
  const bare = path.split("?")[0]!;
  const first = bare.split("/")[1];
  if (first === "forgot-password" || first === "reset-password") return <RecoveryPage />;
  if (first === "help") return signedIn ? <HelpPage /> : <HelpSignedOut />;
  if (first === "account") return <AccountPage />;
  if (first === "admin") return <InstallationPage />;
  if (bare === "/integrations") return <IntegrationsPage />;
  if (bare === "/authorize") return <AuthorizePage key={path} />;
  const invite = matchPath("/invite/:token", path);
  if (invite)
    return (
      <ParamsProvider params={invite}>
        <InvitePage key={invite.token} />
      </ParamsProvider>
    );
  return <Navigate to="/" replace />;
}
