"use strict";

// Field guidance catalog: art sheets and placements for the Act 1 guidance
// objects (GuidanceLandmark, BreadcrumbTrail, DashEdge, InteractGlint).
// Moving a light or adding a dash edge is a row here, not code. This file
// fills SF.FieldFeelData.guidance (the FieldFeelData shell is a counted
// assign in js/data.js). The objects and sw.js read this same row.
(function (root) {
  var DIR = "assets/field/guidance/";

  // Sheets as delivered (Game Art & Motion, Dec 5 2026). Frames run left
  // to right in one row; anchor is in art pixels inside one cell.
  var art = {
    great_lamp: {
      version: "v1",
      sheets: {
        unlit: { file: "unlit.png", cell: [48, 112], frames: 1, fps: 0, anchor: [24, 111] },
        // Still lit frame (frame 0 of the loop), shown under reduced motion.
        lit: { file: "lit.png", cell: [48, 112], frames: 1, fps: 0, anchor: [24, 111] },
        lit_loop: { file: "lit_loop.png", cell: [48, 112], frames: 4, fps: 4, anchor: [24, 111] }
      }
    },
    breadcrumb_light: {
      // v2 is current; v1 stays in the repo beside it.
      version: "v2",
      sheets: {
        lit: { file: "lit.png", cell: [16, 16], frames: 4, fps: 5, anchor: [8, 15] }
      }
    },
    dash_edge: {
      version: "v1",
      sheets: {
        // east runs east-west (an edge you cross going north or south);
        // ns runs north-south (an edge you cross going east or west).
        east: { file: "east.png", cell: [32, 16], frames: 4, fps: 3, anchor: [16, 8] },
        ns: { file: "ns.png", cell: [16, 32], frames: 4, fps: 3, anchor: [8, 16] }
      }
    },
    great_lamp_fx: {
      // Add-ons for the lamp. They replace the old code-drawn bloom and the
      // shards-ready ring (SF.drawLampCrystal), which do not come back as code.
      version: "v1",
      sheets: {
        // Under the lamp: anchor (32,31) shares the lamp's world anchor.
        ready_glow: { file: "ready_glow.png", cell: [64, 32], frames: 4, fps: 2.5, anchor: [32, 31] },
        // Behind the lamp head, centred on the flame. v2 is the dithered
        // bloom; v1 (opaque rings, the first stopgap) stays in the repo beside
        // it. Faded by opacity only, never tinted. A sheet may name its own
        // version; otherwise it takes the art's.
        reveal_bloom: { version: "v2", file: "reveal_bloom.png", cell: [96, 96], frames: 1, fps: 0, anchor: [48, 48] }
      }
    },
    interact_glint: {
      version: "v1",
      sheets: {
        glint: { file: "glint.png", cell: [16, 16], frames: 4, fps: 8, anchor: [8, 8] }
      }
    }
  };

  // Loop lengths differ on purpose (lamp 1.0 s, lights 0.8 s, edge 1.33 s,
  // glint 0.5 s) so nothing on screen pulses in step.
  var landmark = {
    art: "great_lamp",
    islands: ["emberhold"],
    // The tile world only (the code-world fallback has its own lamp).
    world: "tiles",
    // Where the lamp's base anchor goes, in world pixels. It must be the
    // game's own lamp: the object stands down if SF.LAMP is further than
    // matchPx from this spot.
    at: { x: 1616, y: 192 },
    matchPx: 4,
    unlit: "unlit",
    litStill: "lit",
    litLoop: "lit_loop",
    // The lighting reveal shows the lit lamp once its flare passes this.
    flareLitAt: 0.35
  };

  // Shown under the lamp while the Wayfarer holds every shard and has not
  // lit it yet. 2.5 fps (a 1.6 s pulse; the art says 3) so it does not beat
  // with the dash edge's 1.33 s pulse.
  var readyGlow = {
    art: "great_lamp_fx",
    sheet: "ready_glow",
    // Same spot, island and world rules as the landmark row.
    quest: "gather"
  };

  // The bloom behind the lamp head for the moment it lights: the reveal
  // pan's flare, and the lighting cutscene. Opacity only (maxAlpha), gold
  // as drawn. flameCell is the flame's spot in the lamp's 48x112 cell.
  var revealBloom = {
    art: "great_lamp_fx",
    sheet: "reveal_bloom",
    flameCell: [24, 20],
    maxAlpha: 1,
    // The lighting cutscene: seconds into it (the lamp lights at atS, as
    // SF.applyCutscene does), then rise, hold and fade.
    lighting: { atS: 1.15, riseS: 0.25, holdS: 0.4, fadeS: 1.2 }
  };

  var breadcrumbs = {
    art: "breadcrumb_light",
    sheet: "lit",
    island: "emberhold",
    world: "tiles",
    // Each light starts its loop this much later than the one before, so
    // the trail flickers out of step.
    phaseStepS: 0.29,
    // Wake stones -> Maren's cottage -> the Great Lamp -> the span edge.
    // Sampled along the dirt road (the paths layer of emberhold.tmj), set
    // just beside it so they never stand in the walkway.
    points: [
      { x: 954, y: 1042 },
      { x: 1088, y: 930 },
      { x: 1200, y: 802 },
      { x: 1336, y: 710 },
      { x: 1202, y: 616 },
      { x: 1177, y: 404 },
      { x: 1248, y: 704 },
      { x: 1472, y: 584 },
      { x: 1582, y: 384 },
      { x: 1606, y: 312 },
      { x: 1744, y: 336 },
      { x: 1868, y: 305 }
    ]
  };

  var dashEdges = {
    art: "dash_edge",
    island: "emberhold",
    world: "tiles",
    points: [
      // The teach gap east of the lamp: a north-south edge at the span.
      { id: "teach-gap", x: 1974, y: 280, sheet: "ns" }
    ]
  };

  var glint = {
    art: "interact_glint",
    sheet: "glint",
    // Fade in over this many seconds when something comes into reach.
    fadeInS: 0.15,
    // Same as the old ring: no glint when you stand on the thing.
    hideWithinPx: 22,
    // How far above the thing's point the glint floats, by interact kind.
    liftPx: { npc: 44, lamp: 120, text: 18, chest: 18, other: 18 }
  };

  var precache = [];
  var id, sheet, row;
  for (id in art) {
    if (!Object.prototype.hasOwnProperty.call(art, id)) continue;
    row = art[id];
    for (sheet in row.sheets) {
      if (!Object.prototype.hasOwnProperty.call(row.sheets, sheet)) continue;
      row.sheets[sheet].path = DIR + id + "/" + (row.sheets[sheet].version || row.version) + "/" + row.sheets[sheet].file;
      precache.push(row.sheets[sheet].path);
    }
  }

  var sf = root.SF || (root.SF = {});
  var dest = sf.FieldFeelData;
  if (!dest) dest = sf.FieldFeelData = {};
  dest.guidance = {
    dir: DIR,
    art: art,
    landmark: landmark,
    readyGlow: readyGlow,
    revealBloom: revealBloom,
    breadcrumbs: breadcrumbs,
    dashEdges: dashEdges,
    glint: glint,
    precache: precache
  };
})(typeof window !== "undefined" ? window : self);
