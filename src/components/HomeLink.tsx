import type { MouseEvent, ReactNode } from "react";

interface HomeLinkProps {
  /** Runs on a plain left click, in place of a full page load. */
  onNavigate: () => void;
  className?: string;
  "aria-label"?: string;
  children: ReactNode;
}

/**
 * A real link to "/" so the browser offers "Open in new tab" (right-click,
 * Cmd/Ctrl-click, middle-click). A new tab starts clean since the session
 * snapshot lives in per-tab sessionStorage. A plain click is handled in-app
 * by `onNavigate` instead of reloading the page.
 */
export const HomeLink = ({ onNavigate, className, children, ...rest }: HomeLinkProps) => {
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate();
  };
  return (
    <a href="/" onClick={handleClick} className={className} aria-label={rest["aria-label"]}>
      {children}
    </a>
  );
};
