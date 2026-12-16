// XZX-54: shows "RailLink is off" over the map when the map server stops (Quit, the control window closed, or
// RailLink.exe --stop), instead of a map that just looks frozen. Polls /api/me every 2 s; two failed polls in a row
// (no answer at all, not an HTTP error) show the overlay. When RailLink answers again the page reloads.
(function () {
    "use strict";
    var fails = 0, shown = false, box = null;
    function show() {
        if (shown) return;
        shown = true;
        box = document.createElement("div");
        box.id = "raillink-off";
        box.setAttribute("role", "alert");
        box.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(10,13,11,0.9);display:flex;align-items:center;justify-content:center;font:15px/1.4 'Segoe UI',sans-serif;color:#f3efe4";
        box.innerHTML = '<div style="text-align:center;max-width:440px;padding:24px;border:2px solid #d85a30;border-radius:8px;background:#141a16">' +
            '<div style="font-size:28px;font-weight:600;color:#d85a30;margin-bottom:10px">RailLink is off</div>' +
            '<div>The map server and the bridge to the game were stopped, so this map is not live.</div>' +
            '<div style="color:#b7b1a4;margin-top:8px">Start RailLink.exe again and this page comes back by itself.</div></div>';
        document.body.appendChild(box);
        document.title = "RailLink (off)";
    }
    function poll() {
        var ctl = typeof AbortController === "function" ? new AbortController() : null;
        var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 3000);
        fetch("/api/me", { cache: "no-store", signal: ctl ? ctl.signal : undefined }).then(function () {
            clearTimeout(timer);
            fails = 0;
            if (shown) location.reload();
        }).catch(function () {
            clearTimeout(timer);
            fails++;
            if (fails >= 2) show();
        });
    }
    setInterval(poll, 2000);
})();
