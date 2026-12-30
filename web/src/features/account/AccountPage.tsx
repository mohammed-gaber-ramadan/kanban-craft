// "My account": what a person decides about their own account (ADR-0034).
import { HistoryIcon, KeyRoundIcon, MonitorSmartphoneIcon, ShieldIcon, SparklesIcon, UserRoundIcon } from "lucide-react";
import { Connections } from "@/features/ai/Connections";
import { useText } from "@/features/v3/text";
import { account } from "@/lib/api-account";
import { SettingsPages } from "./parts";
import { Privacy } from "./Privacy";
import { Profile } from "./Profile";
import { Security } from "./Security";
import { SecurityLog } from "./SecurityLog";
import { Sessions } from "./Sessions";

export default function AccountPage() {
  const { tt } = useText();
  return (
    <SettingsPages
      base="/account"
      title={tt("account.title", "My account")}
      intro={tt("account.intro", "Your name, how you sign in, and what is kept about you. Only you can change these settings.")}
      sections={[
        { id: "profile", title: tt("account.profile", "Profile"), icon: <UserRoundIcon aria-hidden="true" />, page: () => <Profile /> },
        { id: "security", title: tt("account.security", "Security"), icon: <KeyRoundIcon aria-hidden="true" />, page: () => <Security /> },
        { id: "sessions", title: tt("account.sessions", "Active sessions"), icon: <MonitorSmartphoneIcon aria-hidden="true" />, page: () => <Sessions /> },
        {
          id: "activity",
          title: tt("account.activity", "Security activity"),
          icon: <HistoryIcon aria-hidden="true" />,
          page: () => (
            <SecurityLog
              name="me"
              load={account.events}
              intro={tt("log.mine", "What happened around signing in and access to your account, newest first. If you see something you don’t recognise, change your password and sign out everywhere.")}
            />
          ),
        },
        { id: "ai", title: tt("ai.title", "AI connections"), icon: <SparklesIcon aria-hidden="true" />, page: () => <Connections /> },
        { id: "privacy", title: tt("account.privacy", "Privacy and data"), icon: <ShieldIcon aria-hidden="true" />, page: () => <Privacy /> },
      ]}
    />
  );
}
