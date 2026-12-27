const STORAGE_KEY = "dittos-theme";
const TRANSITION_MS = 820;

const root = document.documentElement;
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const themeColorMeta = document.querySelector('meta[name="theme-color"]');
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

let transitionTimer = 0;

function getStoredTheme() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function saveTheme(theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage restrictions (e.g. private browsing / blocked storage).
  }
}

function syncButtonState(button, isDark) {
  if (!(button instanceof HTMLButtonElement)) return;
  button.setAttribute("aria-pressed", String(isDark));
  button.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
}

/** Apply light or dark theme to the document root and sync metadata/toggle state. */
export function applyTheme(theme, { animate = false, persist = false } = {}) {
  const isDark = theme === "dark";

  if (animate && !reducedMotionQuery.matches) {
    root.classList.add("theme-transitioning");
    window.clearTimeout(transitionTimer);
    transitionTimer = window.setTimeout(() => {
      root.classList.remove("theme-transitioning");
    }, TRANSITION_MS);
  }

  root.classList.toggle("dark", isDark);

  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute("content", persist || getStoredTheme() ? theme : "light dark");
  }
  if (themeColorMeta) {
    themeColorMeta.setAttribute("content", isDark ? "#090D16" : "#1D6FF2");
  }
  if (persist) {
    saveTheme(theme);
  }

  syncButtonState(document.querySelector("#theme-toggle"), isDark);
}

/** Initialize the Sun-Moon theme toggle and system/tab synchronization. */
export function initThemeToggle(selector = "#theme-toggle") {
  const button = document.querySelector(selector);
  if (!(button instanceof HTMLButtonElement)) return;

  syncButtonState(button, root.classList.contains("dark"));

  button.addEventListener("click", () => {
    const next = root.classList.contains("dark") ? "light" : "dark";
    applyTheme(next, { animate: true, persist: true });
  });

  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const next =
      event.newValue === "light" || event.newValue === "dark"
        ? event.newValue
        : darkQuery.matches
          ? "dark"
          : "light";
    applyTheme(next, { animate: true, persist: false });
  });

  darkQuery.addEventListener("change", (event) => {
    if (getStoredTheme()) return;
    applyTheme(event.matches ? "dark" : "light", { animate: true, persist: false });
  });
}

initThemeToggle();
