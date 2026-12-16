// The theme button. Inlined in the head by src/layout.rs, so a saved light theme
// applies before the first paint. The key and the attribute are shared with the
// Vivera site on the same origin: a choice made on one holds on the other.
(function () {
  'use strict';
  var KEY = 'bcb-tema';
  var root = document.documentElement;

  function isLight() {
    return root.getAttribute('data-tema') === 'terang';
  }

  // Storage can be blocked; the button then works for the current page only.
  try {
    if (localStorage.getItem(KEY) === 'terang') root.setAttribute('data-tema', 'terang');
  } catch (e) {}

  document.addEventListener('DOMContentLoaded', function () {
    var button = document.querySelector('.theme-toggle');
    if (!button) return;

    function label() {
      button.setAttribute('aria-label', button.getAttribute(isLight() ? 'data-to-dark' : 'data-to-light'));
    }

    button.addEventListener('click', function () {
      if (isLight()) root.removeAttribute('data-tema');
      else root.setAttribute('data-tema', 'terang');
      try {
        localStorage.setItem(KEY, isLight() ? 'terang' : 'gelap');
      } catch (e) {}
      label();
      document.dispatchEvent(new Event('vivera-theme'));
    });
    label();
    button.hidden = false;
  });
})();
