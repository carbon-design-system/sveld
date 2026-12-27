type Theme = "white" | "g100";

const STORAGE_KEY = "theme";

function applyTheme(value: Theme) {
  // Components that fade a color on hover would also fade it to the new
  // theme. Note the transitions running now, so only the ones the swap
  // starts are canceled below.
  const running = new Set(document.getAnimations());

  document.documentElement.setAttribute("theme", value);
  document.documentElement.style.colorScheme = value === "white" ? "light" : "dark";

  // `getAnimations` flushes styles, which starts the new transitions.
  for (const animation of document.getAnimations()) {
    if (animation instanceof CSSTransition && !running.has(animation)) {
      animation.cancel();
    }
  }
}

// The inline script in index.html sets the first theme.
export function initTheme() {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
    if (!localStorage.getItem(STORAGE_KEY)) applyTheme(event.matches ? "g100" : "white");
  });
}

export function toggleTheme() {
  const next = document.documentElement.getAttribute("theme") === "g100" ? "white" : "g100";
  localStorage.setItem(STORAGE_KEY, next);
  applyTheme(next);
}
