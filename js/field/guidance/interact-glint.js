"use strict";

// InteractGlint. One job: float a small sparkle (real art) over the thing
// you can use right now (a person, an inscription, a chest, the lamp) so
// it reads as "you can use this". It fades in when something comes into
// reach. Lifecycle: Game.init builds it and loads its sheet;
// js/draw/effects.js (the interact hint) is the single attach point and
// calls draw() each frame with the nearest thing or null. While its art
// is not loaded it returns false and the old ring draws as before. It does
// not change what is in reach, the action button, or any dialogue.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("InteractGlint needs Game and GuidanceSheet");
  }

  var InteractGlint = function InteractGlint() {
    this.init();
  };
  Game.InteractGlint = InteractGlint;

  InteractGlint.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    this.target = null;
    this.since = 0;
    var cat = Sheet.catalog();
    this.row = cat && cat.glint ? cat.glint : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("InteractGlint: no glint row in FieldFeelData.guidance");
    }
    this.sheet = this.row ? new Sheet(this.row.art, this.row.sheet) : null;
    return this;
  };

  InteractGlint.prototype.attach = function (game) {
    if (!game || this._attached) return this;
    this.parent = game;
    this._attached = true;
    if (typeof game.register === "function") game.register(this);
    return this;
  };

  InteractGlint.prototype.loadReady = function () {
    return this.sheet ? this.sheet.load() : null;
  };

  InteractGlint.prototype.ready = function () {
    return !!(this.sheet && this.sheet.ready());
  };

  InteractGlint.prototype.nowS = function () {
    if (typeof this.clock === "function") return this.clock();
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  };

  InteractGlint.prototype.reduced = function () {
    return Sheet.reducedMotion();
  };

  InteractGlint.prototype.liftFor = function (kind) {
    var lift = this.row && this.row.liftPx ? this.row.liftPx : {};
    if (typeof lift[kind] === "number") return lift[kind];
    return typeof lift.other === "number" ? lift.other : 0;
  };

  // near: the nearest interact ({ kind, ref }) or null; (x, y) its point;
  // player: the player's position. Returns true when the glint owns the
  // hint this frame (drawn, or held back because you stand on the thing),
  // false when the art is not ready so the caller keeps its old ring.
  InteractGlint.prototype.draw = function (ctx, near, x, y, player) {
    if (!this.ready()) return false;
    var t = this.nowS();
    var ref = near ? near.ref : null;
    if (ref !== this.target) {
      this.target = ref;
      this.since = t;
    }
    if (!near) return true;
    if (player && Math.hypot(x - player.x, y - player.y) < (this.row.hideWithinPx || 0)) return true;
    var reduced = this.reduced();
    var fade = this.row.fadeInS > 0 ? Math.min(1, Math.max(0, (t - this.since) / this.row.fadeInS)) : 1;
    var alpha = reduced ? 1 : fade;
    this.sheet.draw(ctx, x, y - this.liftFor(near.kind), this.sheet.frameAt(t, 0, reduced), alpha);
    return true;
  };

  InteractGlint.prototype.destroy = function () {
    if (this.parent && typeof this.parent.unregister === "function") this.parent.unregister(this);
    if (this.sheet) this.sheet.destroy();
    this.parent = null;
    this._attached = false;
    this.target = null;
    return this;
  };
})();
