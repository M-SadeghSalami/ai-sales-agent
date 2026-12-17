export type Theme = "light" | "dark";

const KEY = "ai-sales-agent:theme";

function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

/** A ?theme=light|dark query parameter wins (handy for screenshots), then the saved choice. */
export function savedTheme(): Theme | null {
  const fromUrl = new URLSearchParams(window.location.search).get("theme");
  if (isTheme(fromUrl)) return fromUrl;
  const stored = localStorage.getItem(KEY);
  return isTheme(stored) ? stored : null;
}

export function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme | null) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

export function saveTheme(theme: Theme) {
  localStorage.setItem(KEY, theme);
  applyTheme(theme);
}
