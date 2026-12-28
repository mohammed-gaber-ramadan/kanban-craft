// Minimal hash router (≈1 KB) covering exactly what Kanban Craft needs: hash
// URLs (work on any static host and survive refresh), path parameters, links,
// active links and redirects. Replaces a general-purpose router to keep the
// bundle inside its performance budget.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

function currentPath(): string {
  const raw = window.location.hash.replace(/^#/, "");
  return raw.startsWith("/") ? raw : "/";
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  window.addEventListener("popstate", cb);
  return () => {
    window.removeEventListener("hashchange", cb);
    window.removeEventListener("popstate", cb);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, currentPath, () => "/");
}

export interface NavigateOptions {
  replace?: boolean;
  /** Stored in the history entry (e.g. to know a card panel was opened from its board). */
  state?: Record<string, unknown>;
}

let guard: (() => boolean) | null = null;
/** Asked before a link leaves the page (unsaved changes); null lets everything through. */
export const setGuard = (g: typeof guard) => void (guard = g);

export function navigate(to: string, opts: NavigateOptions = {}) {
  if (guard && !guard()) return;
  const url = `${window.location.pathname}${window.location.search}#${to}`;
  if (opts.replace) window.history.replaceState(opts.state ?? null, "", url);
  else window.history.pushState(opts.state ?? null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** State of the current history entry, if it was created by `navigate`. */
export function historyState(): Record<string, unknown> | null {
  const s = window.history.state as unknown;
  return s && typeof s === "object" ? (s as Record<string, unknown>) : null;
}

export function useNavigate() {
  return useCallback((to: string, opts?: NavigateOptions) => navigate(to, opts), []);
}

/** Matches `/w/:workspaceId/b/:boardId` style patterns; returns params or null. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const s = path.split("?")[0]!.split("/").filter(Boolean);
  if (p.length !== s.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(s[i]!);
    else if (seg !== s[i]) return null;
  }
  return params;
}

const ParamsContext = createContext<Record<string, string>>({});

export function ParamsProvider({ params, children }: { params: Record<string, string>; children: ReactNode }) {
  return <ParamsContext.Provider value={params}>{children}</ParamsContext.Provider>;
}

export function useParams(): Record<string, string | undefined> {
  return useContext(ParamsContext);
}

export function Navigate({ to, replace }: { to: string; replace?: boolean }) {
  useEffect(() => navigate(to, { replace }), [to, replace]);
  return null;
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string };

function handleClick(e: MouseEvent<HTMLAnchorElement>, to: string, onClick?: LinkProps["onClick"]) {
  onClick?.(e);
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(to);
}

export function Link({ to, onClick, ...rest }: LinkProps) {
  return <a href={`#${to}`} onClick={(e) => handleClick(e, to, onClick)} {...rest} />;
}

type NavLinkProps = Omit<LinkProps, "className"> & { className?: (s: { isActive: boolean }) => string };

export function NavLink({ to, className, onClick, ...rest }: NavLinkProps) {
  const path = usePath();
  const isActive = path === to || path.startsWith(`${to}/`);
  return (
    <a
      href={`#${to}`}
      aria-current={isActive ? "page" : undefined}
      className={className?.({ isActive })}
      onClick={(e) => handleClick(e, to, onClick)}
      {...rest}
    />
  );
}
