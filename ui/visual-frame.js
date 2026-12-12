// Draws one visual for the Android app. The app calls window.showVisual(visual, width) and learns the height through
// its AvaNative bridge so the card can fit it.
(function () {
  var box = document.getElementById('v');
  // The visual's own height (the page's would never shrink below the card's current size).
  function tell() { try { if (window.AvaNative) window.AvaNative.height(Math.ceil(box.getBoundingClientRect().height) + 4); } catch (e) { /* fine */ } }
  window.showVisual = function (v, width) {
    box.textContent = '';
    if (v && v.title) { var h = document.createElement('h4'); h.textContent = String(v.title).toUpperCase(); box.append(h); }
    var host = document.createElement('div'); box.append(host);
    try { window.GL.render[v.kind](host, v, Math.max(200, Math.min(900, width || 360))); }
    catch (e) { host.textContent = 'This visual could not be shown here.'; }
    tell(); setTimeout(tell, 300); setTimeout(tell, 1200);
  };
  if (window.ResizeObserver) new ResizeObserver(tell).observe(document.body);
})();
