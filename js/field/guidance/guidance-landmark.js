"use strict";

// GuidanceLandmark. One job: draw the Great Lamp as real art, unlit until
// the lamp is lit and then its slow ember loop, so the goal reads from far
// off (112 px tall). Lifecycle: Game.init builds it and loads its sheets;
// js/draw/entities.js (the lamp's y-sorted entry) is the single attach
// point and calls draw() each frame. When its sheets are not loaded, or
// the island is not in the catalog, draw() returns false and the old lamp
// draws as before. It does not change the lamp's position, its use, the
// lighting cutscene, or any dialogue.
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

  GuidanceLandmark.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    var cat = Sheet.catalog();
    this.row = cat && cat.landmark ? cat.landmark : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("GuidanceLandmark: no landmark row in FieldFeelData.guidance");
    }
    this.unlit = this.row ? new Sheet(this.row.art, this.row.unlit) : null;
    this.lit = this.row ? new Sheet(this.row.art, this.row.lit) : null;
    return this;
  };

  GuidanceLandmark.prototype.attach = function (game) {
    if (!game || this._attached) return this;
    this.parent = game;
    this._attached = true;
    if (typeof game.register === "function") game.register(this);
    return this;
  };

  GuidanceLandmark.prototype.loadReady = function () {
    var jobs = [];
    if (this.unlit) jobs.push(this.unlit.load());
    if (this.lit) jobs.push(this.lit.load());
    return typeof Promise === "function" ? Promise.all(jobs) : null;
  };

  GuidanceLandmark.prototype.ready = function () {
    return !!(this.unlit && this.lit && this.unlit.ready() && this.lit.ready());
  };

  GuidanceLandmark.prototype.applies = function () {
    var row = this.row;
    if (!row || !sf.LAMP) return false;
    return (row.islands || []).indexOf(sf.islandId || "emberhold") >= 0;
  };

  GuidanceLandmark.prototype.nowS = function () {
    if (typeof this.clock === "function") return this.clock();
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  };

  GuidanceLandmark.prototype.reduced = function () {
    return Sheet.reducedMotion();
  };

  // lit: the lamp's lit flag. The lighting cutscene's flare also counts
  // once it passes the catalog's flareLitAt, as the old lamp did.
  GuidanceLandmark.prototype.showLit = function (lit) {
    if (lit) return true;
    var flare = sf.lampFlareAmt ? sf.lampFlareAmt(sf.state) : 0;
    return flare > (this.row ? this.row.flareLitAt : 1);
  };

  GuidanceLandmark.prototype.draw = function (ctx, lit) {
    if (!this.applies() || !this.ready()) return false;
    var sheet = this.showLit(lit) ? this.lit : this.unlit;
    var frame = sheet.frameAt(this.nowS(), 0, this.reduced());
    return sheet.draw(ctx, sf.LAMP.x + (this.row.dx || 0), sf.LAMP.y + (this.row.dy || 0), frame, 1);
  };

  GuidanceLandmark.prototype.destroy = function () {
    if (this.parent && typeof this.parent.unregister === "function") this.parent.unregister(this);
    if (this.unlit) this.unlit.destroy();
    if (this.lit) this.lit.destroy();
    this.parent = null;
    this._attached = false;
    return this;
  };
})();
