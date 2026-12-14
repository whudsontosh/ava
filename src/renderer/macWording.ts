// On a Mac, Ava's pages say "Mac", "Option" and "menu bar" where Windows says "PC", "Alt" and "tray". The pages are
// written once (Windows wording); this rewrites their text in place when Ava runs on macOS.
// Loaded as a plain script (no modules over file://), so it puts one function on window.
(() => {
  const PAIRS: [RegExp, string][] = [
    [/Start with Windows/g, 'Open at login'],
    [/Blocked programs on this PC/g, 'Blocked apps on this Mac'],
    [/e\.g\. steam\.exe, one per line/g, 'app names, e.g. Discord, one per line'],
    [/Windows' speech recognition/g, "macOS's speech recognition"],
    [/Windows speech recognition/g, 'macOS speech recognition'],
    [/Windows speech/g, 'macOS speech'],
    [/\bon this PC\b/g, 'on this Mac'],
    [/\bthis PC\b/g, 'this Mac'],
    [/\bthe PC\b/g, 'the Mac'],
    [/\bfrom the tray\b/g, 'from the menu bar'],
    [/\bthe tray\b/g, 'the menu bar'],
    [/\bby the clock\b/g, 'by the menu bar'],
    [/\bnext to the clock\b/g, 'in the menu bar'],
    [/\bCtrl\+Alt\b/g, 'Ctrl+Option'],
    [/\bCtrl \+ Alt\b/g, 'Ctrl + Option'],
  ];
  // Your own words and Ava's answers are left exactly as they are.
  const SKIP = '#hist, #mem-facts, #mem-reminders, #mem-skills, textarea, input, [data-raw]';
  function rewrite(root: ParentNode) {
    const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.nodeType === Node.TEXT_NODE ? n.parentElement : (n as Element);
      if (host?.closest(SKIP)) continue;
      if (n.nodeType === Node.TEXT_NODE) {
        let t = n.nodeValue ?? '';
        const before = t;
        for (const [re, to] of PAIRS) t = t.replace(re, to);
        // <kbd>Alt</kbd> → Option
        if (t.trim() === 'Alt' && (n.parentElement?.tagName === 'KBD')) t = t.replace('Alt', 'Option');
        if (t !== before) n.nodeValue = t;
      } else {
        const el = n as HTMLElement;
        for (const a of ['title', 'placeholder', 'aria-label']) {
          const v = el.getAttribute?.(a);
          if (!v) continue;
          let w = v;
          for (const [re, to] of PAIRS) w = w.replace(re, to);
          if (w !== v) el.setAttribute(a, w);
        }
      }
    }
  }
  if (!/Macintosh/.test(navigator.userAgent)) return;
  const start = () => {
    rewrite(document.body);
    // Text the page adds later (settings, Home tiles, phone steps) gets the same treatment.
    new MutationObserver((list) => {
      for (const m of list) for (const n of Array.from(m.addedNodes)) {
        if (n.nodeType === Node.TEXT_NODE) rewrite(n.parentNode ?? document.body);
        else if (n.nodeType === Node.ELEMENT_NODE) rewrite(n as Element);
      }
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
