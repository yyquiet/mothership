import { createContext, useContext, useLayoutEffect } from "react";
import type { VisualTheme } from "@mothership/ui/theme";
import { useLoginTheme } from "@mothership/console-extensions/web";

/** Publish only from a mounted route. Account changes dispose the old query client and its projection. */
export const SetConsoleTheme = createContext<(value: VisualTheme | undefined) => void>(() => {});

export function useConsoleTheme(theme: VisualTheme | undefined) {
  const publish = useContext(SetConsoleTheme);
  useLayoutEffect(() => {
    publish(theme);
    return () => publish(undefined);
  }, [publish, theme]);
}

export function usePublicTheme() {
  useConsoleTheme(useLoginTheme());
}
