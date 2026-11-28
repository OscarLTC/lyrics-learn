(() => {
  const key = 'lyrics-learn-theme';
  const root = document.documentElement;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let saved;
  try { saved = window.localStorage.getItem(key); } catch { /* Storage can be blocked. */ }
  let preference = ['light', 'dark'].includes(saved) ? saved : null;
  let button;

  function applyTheme() {
    const theme = preference ?? (system.matches ? 'dark' : 'light');
    root.dataset.theme = theme;
    button?.setAttribute('aria-pressed', String(theme === 'dark'));
  }

  applyTheme();
  system.addEventListener('change', applyTheme);
  document.addEventListener('DOMContentLoaded', () => {
    button = document.getElementById('theme-toggle');
    applyTheme();
    button.addEventListener('click', () => {
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { window.localStorage.setItem(key, preference); } catch { /* Keep the in-page choice. */ }
      applyTheme();
    });
  });
})();
