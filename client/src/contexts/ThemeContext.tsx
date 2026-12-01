import React, { createContext, useContext, useEffect, useState } from "react";

type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

interface ThemeContextType {
  theme: Theme;
  preference: ThemePreference;
  setPreference?: (preference: ThemePreference) => void;
  toggleTheme?: () => void;
  switchable: boolean;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: Theme;
  switchable?: boolean;
}

export function ThemeProvider({
  children,
  defaultTheme = "light",
  switchable = false,
}: ThemeProviderProps) {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    if (switchable) {
      try {
        const stored = localStorage.getItem("theme");
        return stored === "dark" || stored === "light" || stored === "system" ? stored : defaultTheme;
      } catch {
        return defaultTheme;
      }
    }
    return defaultTheme;
  });

  const [systemColorScheme] = useState(() =>
    typeof window === "undefined" ? undefined : window.matchMedia?.("(prefers-color-scheme: dark)"),
  );
  const [systemTheme, setSystemTheme] = useState<Theme>(() =>
    systemColorScheme ? (systemColorScheme.matches ? "dark" : "light") : defaultTheme,
  );
  const theme = preference === "system" ? systemTheme : preference;

  useEffect(() => {
    if (!systemColorScheme || !switchable) return;
    const updateSystemTheme = () => setSystemTheme(systemColorScheme.matches ? "dark" : "light");
    systemColorScheme.addEventListener("change", updateSystemTheme);
    updateSystemTheme();
    return () => systemColorScheme.removeEventListener("change", updateSystemTheme);
  }, [systemColorScheme, switchable]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    if (switchable) {
      try { localStorage.setItem("theme", preference); } catch { /* Theme still works for this session. */ }
    }
  }, [preference, switchable]);

  const toggleTheme = switchable ? () => setPreference(theme === "light" ? "dark" : "light") : undefined;

  return (
    <ThemeContext.Provider value={{ theme, preference, setPreference: switchable ? setPreference : undefined, toggleTheme, switchable }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return context;
}
