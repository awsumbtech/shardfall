"use strict";

// GuidanceLandmark. One job: draw the Great Lamp as real art, unlit until
// the lamp is lit and then its slow ember loop, so the goal reads from far
// off (112 px tall). The spot, the island and the world it belongs to are
// the catalog's landmark row; it stands down if the game's lamp is not at
// that spot (the code-world fallback has a different lamp). Lifecycle:
// Game.init builds it and loads its sheets; js/draw/entities.js (the lamp's
// y-sorted entry) is the single attach point and calls draw() each frame.
// When its sheets are not loaded, draw() returns false and the old lamp
// draws as before. Reduced motion shows the still lit sheet. It does not
// change the lamp's position, its use, the lighting cutscene, or any
// dialogue.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("GuidanceLandmark needs Game and GuidanceSheet");
  }

  var GuidanceLandmark = function GuidanceLandmark() {
    this.init();
  };
  Game.GuidanceLandmark = GuidanceLandmark;
  Sheet.shareBase(GuidanceLandmark);

  GuidanceLandmark.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    var cat = Sheet.catalog();
    this.row = cat && cat.landmark ? cat.landmark : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("GuidanceLandmark: no landmark row in FieldFeelData.guidance");
    }
    var row = this.row;
    this.unlit = row ? new Sheet(row.art, row.unlit) : null;
    this.still = row ? new Sheet(row.art, row.litStill) : null;
    this.loop = row ? new Sheet(row.art, row.litLoop) : null;
    return this;
  };

  GuidanceLandmark.prototype.loadReady = function () {
    var jobs = [];
    if (this.unlit) jobs.push(this.unlit.load());
    if (this.still) jobs.push(this.still.load());
    if (this.loop) jobs.push(this.loop.load());
    return typeof Promise === "function" ? Promise.all(jobs) : null;
  };

  GuidanceLandmark.prototype.ready = function () {
    return !!(this.unlit && this.still && this.loop && this.unlit.ready() && this.still.ready() && this.loop.ready());
  };

  // The catalog's spot, when it applies here: right island, tile world, and
  // the game's own lamp sits on it.
  GuidanceLandmark.prototype.spot = function () {
    var row = this.row;
    if (!row || !row.at || !Sheet.rowApplies(row) || !sf.LAMP) return null;
    if (Math.hypot(sf.LAMP.x - row.at.x, sf.LAMP.y - row.at.y) > (row.matchPx || 0)) return null;
    return row.at;
  };

  GuidanceLandmark.prototype.applies = function () {
    return !!this.spot();
  };

  // lit: the lamp's lit flag. The lighting reveal's flare also counts once
  // it passes the catalog's flareLitAt, as the old lamp did.
  GuidanceLandmark.prototype.showLit = function (lit) {
    if (lit) return true;
    var flare = sf.lampFlareAmt ? sf.lampFlareAmt(sf.state) : 0;
    return flare > (this.row ? this.row.flareLitAt : 1);
  };

  GuidanceLandmark.prototype.draw = function (ctx, lit) {
    var at = this.spot();
    if (!at || !this.ready()) return false;
    var reduced = this.reduced();
    var sheet = this.unlit;
    if (this.showLit(lit)) sheet = reduced ? this.still : this.loop;
    return sheet.draw(ctx, at.x, at.y, sheet.frameAt(this.nowS(), 0, reduced), 1);
  };

  GuidanceLandmark.prototype.destroy = function () {
    this.release();
    if (this.unlit) this.unlit.destroy();
    if (this.still) this.still.destroy();
    if (this.loop) this.loop.destroy();
    return this;
  };
})();
