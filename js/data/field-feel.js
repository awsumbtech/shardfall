"use strict";

// Field feel catalog: the tuning numbers for the dash and the camera.
// Change a number here, not in code. This file fills SF.FieldFeelData
// (counted assign in js/data.js). DashForgiveness, CameraLookAhead,
// SF.startDash and the dash button read this same object.
(function (root) {
  var data = {
    dash: {
      // A dash tap this many ms before the dash is ready is kept and fires
      // on the first ready frame. Older taps are dropped, never eaten late.
      bufferMs: 120,
      // A kept tap is dropped when the field stopped updating for longer
      // than this (a menu, a talk, a fight), so it can't fire on return.
      staleMs: 250,
      // Early-tap edge forgiveness: a dash that would end in a gap stretches
      // up to this many pixels to reach the far lip. Normal dash 90 + 24 stays
      // short of the Shardstep ledge (about 155 px).
      edgeSlackPx: 24,
      // How far past the far lip's first solid pixel a stretched dash lands.
      landInsetPx: 4,
      // Cooldowns, in seconds (were SF.DASH_CD / SF.DASH_CD_PLUS).
      cooldownS: 1.15,
      cooldownPlusS: 0.78,
      // Aim assist: how far a dash may turn toward land, in degrees
      // (was SF.DASH_ASSIST_ANGLE).
      assistAngleDeg: 20
    },
    camera: {
      // Look-ahead: target = position + velocity * leadS.
      leadS: 0.3,
      // The lead never gets longer than this, in world pixels. Walking
      // (150 px/s) asks for 45; the follow smoothing (k 5.2 in
      // SF.updateCamera) trails a walker by about 29, so the view ends up
      // about 16 px ahead. A dash asks for far more and is capped here.
      maxLeadPx: 48,
      // Smoothing rate for the lead: blend = 1 - exp(-k * dt).
      k: 6,
      // A jump bigger than this in one frame is a teleport (rescue, warp,
      // load), not movement, so the lead resets instead of swinging.
      teleportPx: 120,
      // dt is clamped to this before use, so one long frame can't swing it.
      maxDtS: 0.05
    }
  };

  var sf = root.SF || (root.SF = {});
  var dest = sf.FieldFeelData;
  if (!dest) dest = sf.FieldFeelData = {};
  dest.dash = data.dash;
  dest.camera = data.camera;
})(typeof window !== "undefined" ? window : self);
