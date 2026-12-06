// Game XY to the same web-mercator tiles the old RROx map used.
// lat = Y / 111300, lng = -X / 111300.

(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.RailLink = api;
})(typeof window !== "undefined" ? window : this, function () {
    var SCALE = 111300;

    function mercator(x, y, zoom) {
        var lat = y / SCALE;
        var lng = -x / SCALE;
        var s = 256 * Math.pow(2, zoom);
        var mx = (lng + 180) / 360 * s;
        var latRad = lat * Math.PI / 180;
        var my = (0.5 - Math.log((1 + Math.sin(latRad)) / (1 - Math.sin(latRad))) / (4 * Math.PI)) * s;
        return { mx: mx, my: my };
    }

    function inverse(mx, my, zoom) {
        var s = 256 * Math.pow(2, zoom);
        var lng = mx / s * 360 - 180;
        var n = Math.PI - 2 * Math.PI * my / s;
        var lat = 180 / Math.PI * Math.atan(Math.sinh(n));
        return { x: -lng * SCALE, y: lat * SCALE };
    }

    function tileIndex(x, y, zoom) {
        var p = mercator(x, y, zoom);
        return { tx: Math.floor(p.mx / 256), ty: Math.floor(p.my / 256) };
    }

    // Old RROx art: bg6 is Pine Valley, bg11 is Lake Valley. Kept only as a manual option.
    function groundSet(level) {
        var name = String(level || "").toLowerCase().replace(/[^a-z]/g, "");
        if (name.indexOf("pinevalley") >= 0) return "bg6";
        if (name.indexOf("lakevalley") >= 0) return "bg11";
        return null;
    }

    // Game map images (art/game, extracted from the game's own map textures).
    // Level name or world path to the map key used in art/game/maps.json.
    var GAME_MAPS = ["AuroraFalls", "MesaPlains", "PineValley", "LakeValley"];
    function gameMap(level) {
        var name = String(level || "").toLowerCase().replace(/[^a-z]/g, "");
        for (var i = 0; i < GAME_MAPS.length; i++) {
            if (name.indexOf(GAME_MAPS[i].toLowerCase()) >= 0) return GAME_MAPS[i];
        }
        return null;
    }

    // Screen pixels per game centimetre at a zoom level (east-west, exact for the mercator x axis).
    function pxPerCm(zoom) {
        return 256 * Math.pow(2, zoom) / (360 * SCALE);
    }

    return { SCALE: SCALE, mercator: mercator, inverse: inverse, tileIndex: tileIndex, groundSet: groundSet, gameMap: gameMap, pxPerCm: pxPerCm, GAME_MAPS: GAME_MAPS };
});
