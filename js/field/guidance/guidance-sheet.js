"use strict";

// GuidanceSheet. One job: load one catalog sheet from
// FieldFeelData.guidance.art and blit one cell of it through its own
// VisualObject at a world point. It never paints with code; an unloaded or
// missing sheet draws nothing and reports false, so the caller can keep its
// old look. Lifecycle: new GuidanceSheet(artId, sheet) -> load() -> draw()
// each frame -> destroy(). Owned by the four guidance objects; it has no
// attach point of its own. Published on the Game root (js/core/game.js
// builds the owners), not on the SF bag, so it adds no counted assign.
(function () {
  var sf = window.SF;
  var Game = sf && sf.Game;
  var VisualObject = sf && sf.VisualObject;
  if (typeof Game !== "function" || typeof VisualObject !== "function") {
    throw new Error("GuidanceSheet needs Game and VisualObject");
  }

  var GuidanceSheet = function GuidanceSheet(artId, sheetName) {
    this.init(artId, sheetName);
  };
  Game.GuidanceSheet = GuidanceSheet;

  GuidanceSheet.catalog = function () {
    var data = sf.FieldFeelData;
    return data && data.guidance ? data.guidance : null;
  };

  // Reduced motion, read the same way CameraLookAhead reads it: the game's
  // reduceMotion flag or the system setting. Not the flash-safety option
  // (calm), which is on by default.
  GuidanceSheet.reducedMotion = function () {
    if (sf.reduceMotion) return true;
    try {
      return !!(typeof window !== "undefined" && window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (err) {
      return false;
    }
  };

  // Shared boilerplate for the guidance objects (each keeps its own job,
  // file and attach point): attach once to the Game root, a clock a test
  // can replace, and the reduced-motion read. Called once per constructor
  // at load. Methods an object defines itself are left alone.
  GuidanceSheet.shareBase = function (Ctor) {
    var proto = Ctor.prototype;
    if (!proto.attach) {
      proto.attach = function (game) {
        if (!game || this._attached) return this;
        this.parent = game;
        this._attached = true;
        if (typeof game.register === "function") game.register(this);
        return this;
      };
    }
    if (!proto.nowS) {
      proto.nowS = function () {
        if (typeof this.clock === "function") return this.clock();
        return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
      };
    }
    if (!proto.reduced) {
      proto.reduced = function () {
        return GuidanceSheet.reducedMotion();
      };
    }
    if (!proto.release) {
      proto.release = function () {
        if (this.parent && typeof this.parent.unregister === "function") this.parent.unregister(this);
        this.parent = null;
        this._attached = false;
        return this;
      };
    }
    return Ctor;
  };

  // True when a catalog row applies here: right island and right world
  // (the tile world; the code-world fallback has other coordinates).
  GuidanceSheet.rowApplies = function (row) {
    if (!row) return false;
    var island = sf.islandId || "emberhold";
    var islands = row.islands || (row.island ? [row.island] : null);
    if (islands && islands.indexOf(island) < 0) return false;
    if (row.world && sf.worldSource !== row.world) return false;
    return true;
  };

  // The lamp's spot from the landmark row, when it applies here: right
  // island, tile world, and the game's own lamp sits on it. Null otherwise.
  // The landmark and its two lamp add-ons all stand on this one test.
  GuidanceSheet.lampSpot = function () {
    var cat = GuidanceSheet.catalog();
    var row = cat && cat.landmark;
    if (!row || !row.at || !GuidanceSheet.rowApplies(row) || !sf.LAMP) return null;
    if (Math.hypot(sf.LAMP.x - row.at.x, sf.LAMP.y - row.at.y) > (row.matchPx || 0)) return null;
    return row.at;
  };

  GuidanceSheet.prototype.init = function (artId, sheetName) {
    this.artId = artId;
    this.sheetName = sheetName;
    this.image = null;
    this._loading = null;
    this.spec = this.lookup();
    this.sprite = new VisualObject({ name: "guidance:" + artId + "/" + sheetName });
    this.sprite.attach(this);
    return this;
  };

  GuidanceSheet.prototype.lookup = function () {
    var cat = GuidanceSheet.catalog();
    var art = cat && cat.art && cat.art[this.artId];
    var spec = art && art.sheets && art.sheets[this.sheetName];
    var ok = !!(spec && spec.path && spec.cell && spec.cell[0] > 0 && spec.cell[1] > 0 && spec.frames > 0 && spec.anchor);
    if (!ok) {
      if (typeof console !== "undefined" && console.error) {
        console.error("GuidanceSheet: no catalog sheet " + this.artId + "/" + this.sheetName);
      }
      return null;
    }
    return spec;
  };

  GuidanceSheet.prototype.load = function () {
    var self = this;
    var loader = sf.AssetLoader;
    if (this._loading) return this._loading;
    if (!this.spec || !loader || typeof loader.image !== "function") {
      this._loading = typeof Promise === "function" ? Promise.resolve(this) : null;
      return this._loading;
    }
    this._loading = loader.image(this.spec.path).then(function (image) {
      self.setImage(image);
      return self;
    }, function () {
      return self;
    });
    return this._loading;
  };

  GuidanceSheet.prototype.setImage = function (image) {
    this.image = VisualObject.imageSize(image) ? image : null;
    if (!this.image && this.spec && typeof console !== "undefined" && console.error) {
      console.error("GuidanceSheet: sheet did not load " + this.spec.path);
    }
    return this;
  };

  GuidanceSheet.prototype.ready = function () {
    return !!(this.spec && VisualObject.imageSize(this.image));
  };

  // Loop frame at time tS (seconds), started phaseS late. Reduced motion
  // and one-frame sheets hold frame 0.
  GuidanceSheet.prototype.frameAt = function (tS, phaseS, reduced) {
    var spec = this.spec;
    if (!spec || reduced || !(spec.frames > 1) || !(spec.fps > 0)) return 0;
    var n = Math.floor(((tS || 0) + (phaseS || 0)) * spec.fps);
    var f = n % spec.frames;
    return f < 0 ? f + spec.frames : f;
  };

  // Blits cell `frame` with its anchor on (x, y), whole pixels, at the
  // given opacity (an opacity fade only; no tint). True only when drawn.
  GuidanceSheet.prototype.draw = function (ctx, x, y, frame, alpha) {
    if (!ctx || !this.ready()) return false;
    var spec = this.spec;
    var a = typeof alpha === "number" ? alpha : 1;
    if (!(a > 0.004)) return false;
    var f = Math.max(0, Math.min(spec.frames - 1, frame | 0));
    this.sprite.image = this.image;
    this.sprite.frame = { x: f * spec.cell[0], y: 0, w: spec.cell[0], h: spec.cell[1] };
    this.sprite.anchor = { x: spec.anchor[0], y: spec.anchor[1] };
    this.sprite.x = Math.round(x);
    this.sprite.y = Math.round(y);
    if (a >= 1) return this.sprite.draw(ctx);
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * a;
    var drew = this.sprite.draw(ctx);
    ctx.restore();
    return drew;
  };

  GuidanceSheet.prototype.destroy = function () {
    if (this.sprite) this.sprite.detach();
    this.image = null;
    return this;
  };
})();
