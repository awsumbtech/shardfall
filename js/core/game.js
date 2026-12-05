"use strict";

// One job: the composition root. It keeps a live reference to the existing
// SF state, holds the canvas and viewport bootstrap, runs the frame loop,
// and registers child objects. window.SF stays the compatibility alias.
// The constructor and the SF.game root are published in js/main.js.
// attach does not write the root. game.state / game.sf accessors live there
// too, as counted write-through to the compatibility bag.
(function () {
  var Game = window.SF && window.SF.Game;
  if (typeof Game !== "function") {
    throw new Error("Game constructor missing");
  }

  Game.prototype.init = function () {
    this.parent = null;
    this._attached = false;
    this._entries = [];
    this._seq = 0;
    this._lastFrame = 0;
    // Canvas and viewport bootstrap. These lived as scattered SF.* members.
    this.view = null;
    this.map = null;
    this.ctx = null;
    this.portraitLock = false;
    this._resizeTick = 0;
    this.resizeWrites = 0;
    this.pixelScale = 1;
    this.BASE_W = 640;
    this.BASE_H = 360;
    this.ASPECT_MIN = 4 / 3;
    this.ASPECT_MAX = 21 / 9;
    // Scene routing: which scene is active, and which screen paints.
    var Router = window.SF && window.SF.SceneRouter;
    if (typeof Router !== "function") throw new Error("SceneRouter missing");
    this.scenes = new Router();
    this.scenes.attach(this);
    // One BattleBackdrop for the battle screen. The battle drawer is the
    // single attach point; this only builds the instance.
    var Backdrop = window.SF && window.SF.BattleBackdrop;
    if (typeof Backdrop !== "function") throw new Error("BattleBackdrop missing");
    this.battleBackdrop = new Backdrop();
    if (typeof this.battleBackdrop.loadReady === "function") this.battleBackdrop.loadReady();
    // One BattleFoeSprite for the battle screen. The battle drawer is the
    // single attach point; this only builds the instance.
    var FoeSprite = window.SF && window.SF.BattleFoeSprite;
    if (typeof FoeSprite !== "function") throw new Error("BattleFoeSprite missing");
    this.battleFoeSprite = new FoeSprite();
    if (typeof this.battleFoeSprite.loadReady === "function") this.battleFoeSprite.loadReady();
    // The field dash's buffer and edge forgiveness, and the camera's
    // look-ahead. js/sim.js is their single attach point; this only builds
    // them. Harnesses that load only the core files have neither.
    var DashFeel = window.SF && window.SF.DashForgiveness;
    var wantField = !!(window.SF && window.SF.FieldFeelData && window.SF.FieldFeelData.dash);
    if (typeof DashFeel === "function" && typeof DashFeel.prototype.ask === "function") {
      this.dashForgiveness = new DashFeel();
      this.dashForgiveness.attach(this);
    } else if (wantField && typeof console !== "undefined" && console.error) {
      console.error("Game.init: DashForgiveness is missing");
    }
    var Look = window.SF && window.SF.CameraLookAhead;
    if (typeof Look === "function" && typeof Look.prototype.offset === "function") {
      this.cameraLookAhead = new Look();
      this.cameraLookAhead.attach(this);
    } else if (wantField && typeof console !== "undefined" && console.error) {
      console.error("Game.init: CameraLookAhead is missing");
    }
    // Act 1 guidance art: the Great Lamp landmark and its two real-art add-ons
    // (ready glow, reveal bloom), the breadcrumb lights, the dash-edge lips
    // and the interact glint. Each draws through its
    // own single attach point (js/draw/entities.js, js/draw.js,
    // js/draw/effects.js); this only builds them and starts their loads.
    var wantGuides = !!(window.SF && window.SF.FieldFeelData && window.SF.FieldFeelData.guidance);
    var guides = [
      ["guidanceLandmark", "GuidanceLandmark"],
      ["lampReadyGlow", "LampReadyGlow"],
      ["lampRevealBloom", "LampRevealBloom"],
      ["breadcrumbTrail", "BreadcrumbTrail"],
      ["dashEdge", "DashEdge"],
      ["interactGlint", "InteractGlint"]
    ];
    var g, Guide;
    for (g = 0; g < guides.length; g++) {
      Guide = Game[guides[g][1]];
      if (wantGuides && typeof Guide === "function") {
        this[guides[g][0]] = new Guide();
        this[guides[g][0]].loadReady();
      } else if (wantGuides && typeof console !== "undefined" && console.error) {
        console.error("Game.init: " + guides[g][1] + " is missing");
      }
    }
    return this;
  };

  Game.prototype.attach = function (parent) {
    if (!parent || this._attached) return this;
    this.parent = parent;
    this._attached = true;
    return this;
  };

  Game.prototype.register = function (obj) {
    if (!obj) return this;
    var i;
    for (i = 0; i < this._entries.length; i++) {
      if (this._entries[i].obj === obj) return this;
    }
    this._entries.push({ obj: obj, order: this._seq });
    this._seq += 1;
    return this;
  };

  Game.prototype.unregister = function (obj) {
    var i;
    for (i = 0; i < this._entries.length; i++) {
      if (this._entries[i].obj === obj) {
        this._entries.splice(i, 1);
        break;
      }
    }
    return this;
  };

  Game.prototype.objects = function () {
    var out = [];
    var i;
    for (i = 0; i < this._entries.length; i++) out.push(this._entries[i].obj);
    return out;
  };

  // Low z first. Equal z keeps registration order.
  Game.prototype.ordered = function () {
    var copy = this._entries.slice();
    copy.sort(function (a, b) {
      var az = typeof a.obj.z === "number" ? a.obj.z : 0;
      var bz = typeof b.obj.z === "number" ? b.obj.z : 0;
      if (az !== bz) return az - bz;
      return a.order - b.order;
    });
    var out = [];
    var i;
    for (i = 0; i < copy.length; i++) out.push(copy[i].obj);
    return out;
  };

  // The page frame loop. It still calls the existing SF.update path and
  // draws through the SceneRouter (game.scenes). Child VisualObjects are not
  // walked from here yet.
  Game.prototype.startLoop = function () {
    var game = this;
    this._lastFrame = performance.now();
    requestAnimationFrame(function tick(now) {
      game.frame(now);
      requestAnimationFrame(tick);
    });
    return this;
  };

  Game.prototype.frame = function (now) {
    var last = this._lastFrame || now;
    var dt = Math.min(0.05, (now - last) / 1000);
    this._lastFrame = now;
    var SF = window.SF;
    if (this.portraitLock) {
      this.scenes.draw();
      SF.syncUI();
      this.scenes.notePaint();
      return this;
    }
    SF.update(dt);
    if (SF.feel) {
      try { SF.feel(dt); } catch (err) { /* a sound cue must not stop the frame */ }
    }
    this._resizeTick = (this._resizeTick || 0) + 1;
    if (this._resizeTick % 30 === 0 && SF.resize) SF.resize();
    this.scenes.draw();
    SF.syncUI();
    this.scenes.notePaint();
    return this;
  };

  // Not called from the frame loop. Present so a later step can walk children.
  Game.prototype.update = function (dt) {
    var list = this.ordered();
    var i;
    for (i = 0; i < list.length; i++) {
      if (typeof list[i].update === "function") list[i].update(dt);
    }
    return this;
  };

  Game.prototype.draw = function (ctx) {
    var list = this.ordered();
    var i;
    for (i = 0; i < list.length; i++) {
      if (typeof list[i].draw === "function") list[i].draw(ctx);
    }
    return this;
  };
})();
