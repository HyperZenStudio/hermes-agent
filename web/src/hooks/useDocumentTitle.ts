import { useEffect } from "react";

/**
 * Keep `document.title` in sync with the current route / page state.
 *
 * Usage:
 *   useDocumentTitle("Overview")
 *   useDocumentTitle(`Session ${id}`)
 *
 * The title is always suffixed with " — Hermes Agent" so the browser tab / history
 * item is legible even when the base name is a raw ID or short label.
 */
export function useDocumentTitle(heading: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = heading ? `${heading} — Hermes Agent` : "Hermes Agent — Dashboard";
    return () => {
      document.title = prev;
    };
  }, [heading]);
}
