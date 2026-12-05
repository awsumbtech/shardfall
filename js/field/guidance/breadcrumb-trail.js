"use strict";

// BreadcrumbTrail. One job: stand a row of small lit ground lanterns (real
// art) along the route from the waking stones to Maren's cottage, the
// Great Lamp and the span edge, each flickering out of step. Placement is
// the catalog's breadcrumbs.points. Lifecycle: Game.init builds it and
// loads its sheet; js/draw/entities.js is the single attach point and asks
// for its y-sorted entries each frame. Unloaded art or another island adds
// nothing. It does not block movement, change the route, or talk.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("BreadcrumbTrail needs Game and GuidanceSheet");
  }

  var BreadcrumbTrail = function BreadcrumbTrail() {
    this.init();
  };
  Game.BreadcrumbTrail = BreadcrumbTrail;

  BreadcrumbTrail.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    var cat = Sheet.catalog();
    this.row = cat && cat.breadcrumbs ? cat.breadcrumbs : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("BreadcrumbTrail: no breadcrumbs row in FieldFeelData.guidance");
    }
    this.sheet = this.row ? new Sheet(this.row.art, this.row.sheet) : null;
    return this;
  };

  BreadcrumbTrail.prototype.attach = function (game) {
    if (!game || this._attached) return this;
    this.parent = game;
    this._attached = true;
    if (typeof game.register === "function") game.register(this);
    return this;
  };

  BreadcrumbTrail.prototype.loadReady = function () {
    return this.sheet ? this.sheet.load() : null;
  };

  BreadcrumbTrail.prototype.ready = function () {
    return !!(this.sheet && this.sheet.ready());
  };

  BreadcrumbTrail.prototype.applies = function () {
    return !!(this.row && (sf.islandId || "emberhold") === this.row.island);
  };

  BreadcrumbTrail.prototype.nowS = function () {
    if (typeof this.clock === "function") return this.clock();
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  };

  BreadcrumbTrail.prototype.reduced = function () {
    return Sheet.reducedMotion();
  };

  // Pushes one { y, draw } per light in view onto the entity list.
  // Returns how many it added.
  BreadcrumbTrail.prototype.entries = function (list) {
    if (!list || !this.applies() || !this.ready()) return 0;
    var self = this;
    var view = sf.viewRect && sf.state ? sf.viewRect(24) : null;
    var t = this.nowS();
    var reduced = this.reduced();
    var step = this.row.phaseStepS || 0;
    var added = 0;
    var i;
    for (i = 0; i < this.row.points.length; i++) {
      (function (pt, index) {
        if (view && (pt.x < view.l || pt.x > view.r || pt.y < view.t || pt.y > view.b + 16)) return;
        list.push({
          y: pt.y,
          draw: function (ctx) {
            self.sheet.draw(ctx, pt.x, pt.y, self.sheet.frameAt(t, index * step, reduced), 1);
          }
        });
        added += 1;
      })(this.row.points[i], i);
    }
    return added;
  };

  BreadcrumbTrail.prototype.destroy = function () {
    if (this.parent && typeof this.parent.unregister === "function") this.parent.unregister(this);
    if (this.sheet) this.sheet.destroy();
    this.parent = null;
    this._attached = false;
    return this;
  };
})();
