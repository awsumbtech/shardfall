"use strict";

// One job: the field camera's look-ahead. It turns the Wayfarer's speed
// into a small lead so the camera shows more of where they are going:
// lead = velocity * leadS, capped at maxLeadPx, smoothed with
// 1 - exp(-k * dt) so it runs the same at 30, 60 or 120 fps.
// Under reduced motion (SF.reduceMotion or prefers-reduced-motion) the
// lead is 0. Lifecycle: Game.init builds the one instance as
// game.cameraLookAhead; SF.updateCamera in js/sim.js is the single attach
// point. It keeps the last position and the current lead, and never draws.
// Values live in js/data/field-feel.js (camera row) only; a missing number
// fails closed (lead 0) after a console.error. The constructor is a
// counted CameraLookAhead assign in js/data.js.
(function () {
  var sf = window.SF;
  var CameraLookAhead = sf && sf.CameraLookAhead;
  if (typeof CameraLookAhead !== "function") {
    throw new Error("CameraLookAhead constructor missing");
  }

  CameraLookAhead.prototype.init = function () {
    this.x = 0;
    this.y = 0;
    this.lastX = null;
    this.lastY = null;
    this.parent = null;
    this._attached = false;
    return this;
  };

  CameraLookAhead.prototype.attach = function (parent) {
    if (!parent || this._attached) return this;
    this.parent = parent;
    this._attached = true;
    return this;
  };

  CameraLookAhead.prototype.destroy = function () {
    this.reset();
    this.parent = null;
    this._attached = false;
  };

  CameraLookAhead.prototype.reset = function () {
    this.x = 0;
    this.y = 0;
    this.lastX = null;
    this.lastY = null;
  };

  CameraLookAhead.prototype.row = function () {
    var feel = sf.FieldFeelData;
    return (feel && feel.camera) || null;
  };

  CameraLookAhead.prototype.need = function (row, name) {
    var v = row && row[name];
    if (typeof v !== "number" || !isFinite(v) || v < 0) {
      if (typeof console !== "undefined" && console.error) {
        console.error("CameraLookAhead: FieldFeelData.camera." + name + " is missing");
      }
      return null;
    }
    return v;
  };

  CameraLookAhead.prototype.reduced = function () {
    if (sf.reduceMotion) return true;
    try {
      return !!(typeof window !== "undefined" && window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (err) {
      return false;
    }
  };

  // The lead to add to the player's position this frame.
  CameraLookAhead.prototype.offset = function (p, dt) {
    var row = this.row();
    var lead = this.need(row, "leadS");
    var cap = this.need(row, "maxLeadPx");
    var k = this.need(row, "k");
    var jump = this.need(row, "teleportPx");
    var maxDt = this.need(row, "maxDtS");
    if (lead == null || cap == null || k == null || jump == null || maxDt == null) {
      this.reset();
      return { x: 0, y: 0 };
    }
    if (!p || !lead || !cap || this.reduced()) {
      this.reset();
      return { x: 0, y: 0 };
    }
    var step = Math.min(Math.max(dt || 0, 0), maxDt);
    if (this.lastX == null || !(step > 0)) {
      if (this.lastX == null) {
        this.lastX = p.x;
        this.lastY = p.y;
      }
      return { x: this.x, y: this.y };
    }
    var mx = p.x - this.lastX;
    var my = p.y - this.lastY;
    this.lastX = p.x;
    this.lastY = p.y;
    if (mx * mx + my * my > jump * jump) {
      this.x = 0;
      this.y = 0;
      return { x: 0, y: 0 };
    }
    var tx = (mx / Math.max(dt, 1e-6)) * lead;
    var ty = (my / Math.max(dt, 1e-6)) * lead;
    var len = Math.hypot(tx, ty);
    if (len > cap) {
      tx *= cap / len;
      ty *= cap / len;
    }
    var blend = 1 - Math.exp(-k * step);
    this.x += (tx - this.x) * blend;
    this.y += (ty - this.y) * blend;
    return { x: this.x, y: this.y };
  };
})();
