import React from "react";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

export interface BackButtonProps {
  to?: string;
  label?: string;
  className?: string;
}

const buttonClass =
  "inline-flex items-center gap-2 rounded-xl border border-border bg-muted/50 px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition shadow-sm";

export function BackButton({ to, label = "Back", className = "" }: BackButtonProps) {
  // Client-side navigation when a router is mounted (no full page reload).
  // Falls back to normal browser behaviour where there is no router (e.g. isolated tests).
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;

  const goTo = (destination: string) => {
    if (router) void router.navigate({ to: destination as never });
    else if (typeof window !== "undefined") window.location.assign(destination);
  };

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!to || !router) return;
    // Let the browser handle new-tab / modified clicks.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    e.preventDefault();
    goTo(to);
  };

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    if (typeof window !== "undefined" && window.history.length > 1) {
      if (router) router.history.back();
      else window.history.back();
    } else {
      goTo("/");
    }
  };

  if (to) {
    return (
      <a
        href={to}
        onClick={handleLinkClick}
        className={`${buttonClass} ${className}`}
        aria-label={label}
      >
        <ArrowLeft className="h-4 w-4 shrink-0" />
        <span>{label}</span>
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`${buttonClass} ${className}`}
      aria-label={label}
    >
      <ArrowLeft className="h-4 w-4 shrink-0" />
      <span>{label}</span>
    </button>
  );
}
