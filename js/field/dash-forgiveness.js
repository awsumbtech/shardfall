"use strict";

// One job: make the field dash forgiving.
//  - Input buffer: a dash tap that lands a little before the dash is ready
//    (cooldown or a dash still running) is kept for bufferMs and fires on
//    the first ready frame.
//  - Edge forgiveness: a dash that would end in a gap stretches up to
//    edgeSlackPx so a slightly early tap still reaches the far lip.
//    A late tap needs nothing extra: walking can't leave the lip, and a
//    dash may still start while the feet sink.
//  - applyReach: when the dash is stretched, dashT and i-frames grow with
//    the reach so the dash keeps the same speed and stays invulnerable
//    for the whole crossing.
// Lifecycle: Game.init builds the one instance as game.dashForgiveness;
// js/sim.js is the single attach point (SF.updatePlayer asks it about the
// tap, SF.startDash asks it about the reach and timers). It keeps one
// number (the held tap) and never draws. Values live in
// js/data/field-feel.js (dash row). The constructor is a counted
// DashForgiveness assign in js/data.js.
(function () {
  var sf = window.SF;
  var DashForgiveness = sf && sf.DashForgiveness;
  if (typeof DashForgiveness !== "function") {
    throw new Error("DashForgiveness constructor missing");
  }

  DashForgiveness.prototype.init = function () {
    this.heldMs = 0;
    this.lastSeenMs = null;
    this.parent = null;
    this._attached = false;
    return this;
  };

  DashForgiveness.prototype.attach = function (parent) {
    if (!parent || this._attached) return this;
    this.parent = parent;
    this._attached = true;
    return this;
  };

  DashForgiveness.prototype.destroy = function () {
    this.heldMs = 0;
    this.lastSeenMs = null;
    this.parent = null;
    this._attached = false;
  };

  DashForgiveness.prototype.nowMs = function () {
    if (typeof performance !== "undefined" && performance.now) return performance.now();
    return Date.now();
  };

  DashForgiveness.prototype.row = function () {
    var feel = sf.FieldFeelData;
    return (feel && feel.dash) || null;
  };

  // Read a dash-row number from data only. An explicit 0 is allowed (a
  // value turned off). A missing, non-numeric, or negative value fails.
  DashForgiveness.prototype.num = function (name) {
    var row = this.row();
    var v = row && row[name];
    if (typeof v !== "number" || !isFinite(v) || v < 0) {
      var msg = "DashForgiveness: FieldFeelData.dash." + name + " is missing";
      if (typeof console !== "undefined" && console.error) console.error(msg);
      throw new Error(msg);
    }
    return v;
  };

  DashForgiveness.prototype.ready = function (p) {
    return !!p && !(p.dashCd > 0) && !(p.dashT > 0);
  };

  // Called once per field frame with this frame's tap. Returns "go" when a
  // dash should start now, "cooling" when a tap came too early to keep,
  // and "" otherwise.
  DashForgiveness.prototype.ask = function (p, tapped, dt) {
    var now = this.nowMs();
    var stale = this.num("staleMs");
    var buffer = this.num("bufferMs");
    if (this.lastSeenMs != null && now - this.lastSeenMs > stale) this.heldMs = 0;
    this.lastSeenMs = now;
    if (tapped) this.heldMs = buffer;
    var want = tapped || this.heldMs > 0;
    if (want && this.ready(p)) {
      this.heldMs = 0;
      return "go";
    }
    var waitS = p ? Math.max(p.dashCd || 0, p.dashT || 0) : 0;
    this.heldMs = Math.max(0, this.heldMs - Math.max(0, dt || 0) * 1000);
    if (tapped && waitS * 1000 > buffer) {
      this.heldMs = 0;
      return "cooling";
    }
    return "";
  };

  // Reach for a dash from (x, y) along the unit (nx, ny). The dash only
  // stretches over a gap this same dash already crosses from the lip
  // (far lip - near lip <= reach), so an early tap is forgiven but no
  // gap that was meant to be too wide (the Shardstep ledge, hook ledges,
  // the rope bridge) opens up. Otherwise the reach is unchanged.
  DashForgiveness.prototype.reachFor = function (x, y, nx, ny, reach) {
    var slack = this.num("edgeSlackPx");
    var inset = this.num("landInsetPx");
    var legal = sf.dashLegal;
    var d, edge, lip, far;
    if (!(slack > 0) || !(reach > 0) || typeof legal !== "function") return reach;
    if (legal(x + nx * reach, y + ny * reach)) return reach;
    edge = -1;
    for (d = 0; d <= reach; d += 1) {
      if (!legal(x + nx * d, y + ny * d)) break;
      edge = d;
    }
    if (edge < 0) return reach;
    lip = -1;
    for (d = Math.ceil(reach) + 1; d <= reach + slack; d += 1) {
      if (legal(x + nx * d, y + ny * d)) {
        lip = d;
        break;
      }
    }
    if (lip < 0 || lip - edge > reach) return reach;
    far = Math.min(reach + slack, lip + inset);
    while (far > lip && !legal(x + nx * far, y + ny * far)) far -= 1;
    return far;
  };

  // Apply a (possibly stretched) reach to the dash timers. A longer reach
  // keeps the same speed, so dashT and i-frames grow with it.
  DashForgiveness.prototype.applyReach = function (p, baseReach, reach) {
    var time = sf.DASH_TIME;
    p.dashReach = reach;
    p.dashT = (baseReach > 0 && time > 0) ? time * (reach / baseReach) : time;
    p.iFrames = Math.max(p.iFrames || 0, p.dashT);
  };
})();
