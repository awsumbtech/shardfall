"use strict";

// DashEdge. One job: mark a dash edge (a gap a dash can clear) with a lit
// lip strip, real art with a slow pulse, so the player reads "dash here"
// without being told. First instance: the teach gap east of the lamp.
// Placement and which strip (ns for a north-south edge, east for an
// east-west edge) are the catalog's dashEdges.points. Lifecycle: Game.init
// builds it and loads its sheets; js/draw.js (after the terrain, before
// the y-sorted entities) is the single attach point. Unloaded art draws
// nothing. It does not change the gap, the dash, or edge forgiveness.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("DashEdge needs Game and GuidanceSheet");
  }

  var DashEdge = function DashEdge() {
    this.init();
  };
  Game.DashEdge = DashEdge;

  DashEdge.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    this.sheets = {};
    var cat = Sheet.catalog();
    this.row = cat && cat.dashEdges ? cat.dashEdges : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("DashEdge: no dashEdges row in FieldFeelData.guidance");
    }
    var i, name;
    for (i = 0; this.row && i < this.row.points.length; i++) {
      name = this.row.points[i].sheet;
      if (!this.sheets[name]) this.sheets[name] = new Sheet(this.row.art, name);
    }
    return this;
  };

  DashEdge.prototype.attach = function (game) {
    if (!game || this._attached) return this;
    this.parent = game;
    this._attached = true;
    if (typeof game.register === "function") game.register(this);
    return this;
  };

  DashEdge.prototype.loadReady = function () {
    var jobs = [];
    var name;
    for (name in this.sheets) {
      if (Object.prototype.hasOwnProperty.call(this.sheets, name)) jobs.push(this.sheets[name].load());
    }
    return typeof Promise === "function" ? Promise.all(jobs) : null;
  };

  DashEdge.prototype.ready = function () {
    var name;
    var any = false;
    for (name in this.sheets) {
      if (!Object.prototype.hasOwnProperty.call(this.sheets, name)) continue;
      if (!this.sheets[name].ready()) return false;
      any = true;
    }
    return any;
  };

  DashEdge.prototype.applies = function () {
    return !!(this.row && (sf.islandId || "emberhold") === this.row.island);
  };

  DashEdge.prototype.nowS = function () {
    if (typeof this.clock === "function") return this.clock();
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  };

  DashEdge.prototype.reduced = function () {
    return Sheet.reducedMotion();
  };

  // Returns how many edges it drew.
  DashEdge.prototype.draw = function (ctx) {
    if (!ctx || !this.applies() || !this.ready()) return 0;
    var t = this.nowS();
    var reduced = this.reduced();
    var drawn = 0;
    var i, pt, sheet;
    for (i = 0; i < this.row.points.length; i++) {
      pt = this.row.points[i];
      sheet = this.sheets[pt.sheet];
      if (sheet && sheet.draw(ctx, pt.x, pt.y, sheet.frameAt(t, 0, reduced), 1)) drawn += 1;
    }
    return drawn;
  };

  DashEdge.prototype.destroy = function () {
    var name;
    if (this.parent && typeof this.parent.unregister === "function") this.parent.unregister(this);
    for (name in this.sheets) {
      if (Object.prototype.hasOwnProperty.call(this.sheets, name)) this.sheets[name].destroy();
    }
    this.parent = null;
    this._attached = false;
    return this;
  };
})();
