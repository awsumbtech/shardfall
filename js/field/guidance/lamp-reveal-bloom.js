"use strict";

// LampRevealBloom. One job: a gold bloom (real art) behind the Great Lamp's
// head for the moment it lights: during the reveal pan's flare, and in the
// lighting cutscene once the lamp lights (rise, hold, fade). It replaces
// the code-drawn gold bloom the old lamp drawer (drawLampCrystal) used to paint; that
// bloom does not come back as code. It fades by opacity only and keeps its
// own gold. Spot, island and world are the landmark row's. Lifecycle:
// Game.init builds it and loads its sheet; js/draw/entities.js (the lamp's
// y-sorted entry, before the lamp is drawn, so the bloom sits behind it) is
// the single attach point and calls draw(ctx) each frame. It does not
// change the lamp, the cutscene, the reveal pan, or any dialogue.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("LampRevealBloom needs Game and GuidanceSheet");
  }

  var LampRevealBloom = function LampRevealBloom() {
    this.init();
  };
  Game.LampRevealBloom = LampRevealBloom;
  Sheet.shareBase(LampRevealBloom);

  LampRevealBloom.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    var cat = Sheet.catalog();
    this.row = cat && cat.revealBloom ? cat.revealBloom : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("LampRevealBloom: no revealBloom row in FieldFeelData.guidance");
    }
    this.sheet = this.row ? new Sheet(this.row.art, this.row.sheet) : null;
    return this;
  };

  LampRevealBloom.prototype.loadReady = function () {
    return this.sheet ? this.sheet.load() : null;
  };

  LampRevealBloom.prototype.ready = function () {
    return !!(this.sheet && this.sheet.ready());
  };

  // 0..1: the reveal pan's flare, or the lighting cutscene's rise, hold
  // and fade, whichever is higher.
  LampRevealBloom.prototype.amount = function () {
    var s = sf.state;
    var row = this.row;
    if (!s || !row) return 0;
    var flare = sf.lampFlareAmt ? sf.lampFlareAmt(s) : 0;
    var amt = 0;
    var L = row.lighting;
    if (s.mode === "cutscene" && s.cut && L) {
      var t = s.cut.t - L.atS;
      if (t >= 0 && t < L.riseS) amt = L.riseS > 0 ? t / L.riseS : 1;
      else if (t >= L.riseS && t < L.riseS + L.holdS) amt = 1;
      else if (t >= L.riseS + L.holdS && t < L.riseS + L.holdS + L.fadeS) amt = 1 - (t - L.riseS - L.holdS) / L.fadeS;
    }
    return Math.max(0, Math.min(1, Math.max(flare || 0, amt)));
  };

  LampRevealBloom.prototype.draw = function (ctx) {
    var at = Sheet.lampSpot();
    if (!at || !this.ready()) return false;
    var amt = this.amount();
    if (!(amt > 0)) return false;
    var cat = Sheet.catalog();
    var lamp = cat.art[cat.landmark.art].sheets[cat.landmark.unlit];
    var fx = this.row.flameCell;
    return this.sheet.draw(ctx, at.x + fx[0] - lamp.anchor[0], at.y + fx[1] - lamp.anchor[1], 0, amt * (this.row.maxAlpha || 0));
  };

  LampRevealBloom.prototype.destroy = function () {
    this.release();
    if (this.sheet) this.sheet.destroy();
    return this;
  };
})();
