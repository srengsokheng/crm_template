// Runs before the page is drawn, so that dark mode doesn't start with a light flash. Same rule as applyTheme in src/app/theme.ts.
// A file of its own because the content security policy allows no inline scripts.
(function () {
  var theme;
  try { theme = localStorage.getItem('crm-theme'); } catch { /* storage is off */ }
  var dark = theme === 'dark' || (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
