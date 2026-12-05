"use strict";

// LampReadyGlow. One job: a calm gold pulse (real art) under the Great Lamp
// while the Wayfarer holds every shard and has not lit it, so "bring them
// here" reads from the lamp itself. It replaces the code-drawn shards-ready
// ring the old lamp drawer (drawLampCrystal) used to paint; that ring does not come
// back as code. Spot, island and world are the landmark row's (the object
// stands down off the spot). Lifecycle: Game.init builds it and loads its
// sheet; js/draw/entities.js (the lamp's y-sorted entry, before the lamp is
// drawn, so the glow sits under it) is the single attach point and calls
// draw(ctx, lit) each frame. It does not change the lamp, the shard count,
// the quest, or any dialogue. Reduced motion holds frame 0.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var Sheet = Game && Game.GuidanceSheet;
  if (typeof Game !== "function" || typeof Sheet !== "function") {
    throw new Error("LampReadyGlow needs Game and GuidanceSheet");
  }

  var LampReadyGlow = function LampReadyGlow() {
    this.init();
  };
  Game.LampReadyGlow = LampReadyGlow;
  Sheet.shareBase(LampReadyGlow);

  LampReadyGlow.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this.clock = null;
    var cat = Sheet.catalog();
    this.row = cat && cat.readyGlow ? cat.readyGlow : null;
    if (!this.row && typeof console !== "undefined" && console.error) {
      console.error("LampReadyGlow: no readyGlow row in FieldFeelData.guidance");
    }
    this.sheet = this.row ? new Sheet(this.row.art, this.row.sheet) : null;
    return this;
  };

  LampReadyGlow.prototype.loadReady = function () {
    return this.sheet ? this.sheet.load() : null;
  };

  LampReadyGlow.prototype.ready = function () {
    return !!(this.sheet && this.sheet.ready());
  };

  // All shards in hand, lamp not lit, quest still gathering: the same test
  // the old ring used.
  LampReadyGlow.prototype.wanted = function (lit) {
    var s = sf.state;
    if (lit || !s || !this.row) return false;
    return s.quest === this.row.quest && (s.shardsHeld || 0) >= sf.QUEST_SHARDS;
  };

  LampReadyGlow.prototype.draw = function (ctx, lit) {
    var at = Sheet.lampSpot();
    if (!at || !this.ready() || !this.wanted(lit)) return false;
    return this.sheet.draw(ctx, at.x, at.y, this.sheet.frameAt(this.nowS(), 0, this.reduced()), 1);
  };

  LampReadyGlow.prototype.destroy = function () {
    this.release();
    if (this.sheet) this.sheet.destroy();
    return this;
  };
})();
