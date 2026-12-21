/* Apply saved theme immediately before first paint (externalized for strict CSP) */
(function () {
  "use strict";
  try {
    var saved = localStorage.getItem("paperlens-theme");
    var prefersDark =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-theme", saved || (prefersDark ? "dark" : "light"));
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "light");
  }
})();
