# Object gate: Act 1 guidance pass, PR 2 (v0.4.44): guidance art

Six new visual objects, one shared sheet blitter, one data catalog. All art
is real image art from Game Art & Motion (`assets/field/guidance/`, copied as
delivered, PixelLab-made, no Kenmi pixels). Opacity fades only; no tints,
recolors, flashes or code-drawn art in any of these files (smoke greps them).

Kenmi tile art is licensed and must stay private. This repo is public, so
the multi-frame proof strips (they show Emberhold's Kenmi tiles) stay on the
box under `/workspace/shardfall-guidance/` and are not committed.

Publishing: the constructors hang on the Game root (`Game.GuidanceLandmark`
and so on), set in their own files from `var Game = window.SF.Game`. That adds
no `SF.*` assign, so OO-AUDIT stays at 5142. The catalog fills
`SF.FieldFeelData.guidance` (the counted shell already in `js/data.js`).

## GuidanceLandmark (js/field/guidance/guidance-landmark.js)
1. Owner object: `GuidanceLandmark`, instance `game.guidanceLandmark` (built and loaded in `Game.init`).
2. One job: draw the Great Lamp as a 48x112 real sprite: `unlit` until the lamp is lit (or the lighting flare passes `flareLitAt`), then the 4-frame `lit_loop` at 4 fps (1.0 s). Base anchor (24,111) at the catalog's `landmark.at` (1616,192). `lit.png` is its still, used under reduced motion. Reduced motion holds frame 0. Lifecycle: create + `loadReady()` in `Game.init` → `attach(game)` → `draw(ctx, lit)` each frame → `destroy()`.
3. Own file + single attach point: the lamp's y-sorted entry in `SF.entityList` (`js/draw/entities.js`). `draw()` returns false while its art is not loaded or off the catalog's island (`emberhold`) and world (`tiles`), or when the game's lamp is not at `at` (the code world), and the old lamp draws.
4. Does not change: the lamp's position, collision, use, the lighting cutscene, the reveal pan, any dialogue. Cinderveil's lamp is untouched.

## LampReadyGlow (js/field/guidance/lamp-ready-glow.js)
1. Owner object: `LampReadyGlow`, instance `game.lampReadyGlow`.
2. One job: show the "shards ready" cue, GAM's `ready_glow` (64x32, 4 frames, 2.5 fps = 1.6 s, anchor (32,31)) on the ground at the lamp, while the quest is `gather`, you hold 5 shards and the lamp is not lit. It replaces the ring the old lamp drawer (`drawLampCrystal`) painted in code; that ring is not used any more. Reduced motion holds frame 0. Lifecycle: create + load in `Game.init` → `attach(game)` → `draw(ctx, lit)` each frame → `destroy()`.
3. Own file + single attach point: the lamp's y-sorted entry in `SF.entityList`, drawn first (under the lamp) and only when the landmark is ready, so they never stack on the old lamp. Position, quest step and threshold come from the catalog row `readyGlow`.
4. Does not change: the shard count, Place shards, the cutscene, the lamp sprite, any dialogue.

## LampRevealBloom (js/field/guidance/lamp-reveal-bloom.js)
1. Owner object: `LampRevealBloom`, instance `game.lampRevealBloom`.
2. One job: put GAM's `reveal_bloom` (96x96, one frame, anchor (48,48)) behind the lamp's flame, fading with opacity only, during the reveal pan (the flare Maren's hint arms) and the lighting cutscene (rise, hold, fade from 1.15 s, same moment the lamp lights). It replaces the gold bloom the old lamp drawer painted in code. It uses GAM's dithered **v2**; v1 (the opaque-ring stopgap) is kept in the repo beside it, and `ready_glow` stays on v1 (the catalog lets a sheet name its own version). Lifecycle: as above, `draw(ctx)` each frame.
3. Own file + single attach point: the lamp's y-sorted entry in `SF.entityList`, drawn after the glow and before the lamp, and only when the landmark is ready. Flame cell and timings are in the catalog row `revealBloom`.
4. Does not change: the reveal pan itself, the camera, the lighting cutscene or its timing, dialogue.

## BreadcrumbTrail (js/field/guidance/breadcrumb-trail.js)
1. Owner object: `BreadcrumbTrail`, instance `game.breadcrumbTrail`.
2. One job: stand 12 lit lanterns (breadcrumb_light **v2**, 4 frames at 5 fps, 0.8 s; each 0.29 s out of step) beside the dirt road from the waking stones past Maren's cottage to the lamp and the span lip. Lifecycle: create + load in `Game.init` → `attach(game)` → `entries(list)` each frame (one y-sorted entry per light in view) → `destroy()`.
3. Own file + single attach point: `SF.entityList` (`js/draw/entities.js`), right after the lamp entry. Placement: `breadcrumbs.points` in `js/data/field-guidance.js`.
4. Does not change: movement or collision (lights are not solid), the route, the coach line, dialogue.

## DashEdge (js/field/guidance/dash-edge.js)
1. Owner object: `DashEdge`, instance `game.dashEdge`.
2. One job: lay a lit lip strip on each dash edge: the `ns` strip (16x32, 4 frames at 3 fps, 1.33 s) centred on the teach gap edge (1974,280); `east` is in the catalog for east-west edges. Lifecycle: create + load in `Game.init` → `attach(game)` → `draw(ctx)` each frame → `destroy()`.
3. Own file + single attach point: `SF.drawField` (`js/draw.js`), after the terrain and before the y-sorted entities (a ground decal). Placement: `dashEdges.points`.
4. Does not change: the gap, the dash, edge forgiveness, collision.

## InteractGlint (js/field/guidance/interact-glint.js)
1. Owner object: `InteractGlint`, instance `game.interactGlint`.
2. One job: float a sparkle (16x16, 4 frames at 8 fps, 0.5 s) over the nearest thing in reach (person, inscription, chest, the lamp), lifted by kind (`liftPx`), fading in over 0.15 s on each new target; hidden while you stand on it (22 px, same as before). Reduced motion: frame 0, shown at once. Lifecycle: create + load in `Game.init` → `attach(game)` → `draw(ctx, near, x, y, player)` each frame (near may be null, which resets the fade) → `destroy()`.
3. Own file + single attach point: the interact hint in `SF.drawFx` (`js/draw/effects.js`). While its art is loaded it owns the hint and the old code-drawn ring is skipped; if the art did not load, the ring draws as before.
4. Does not change: what is in reach, the action button, prompts, dialogue.

## GuidanceSheet (js/field/guidance/guidance-sheet.js)
Not a visual of its own: each object above owns one or two. One job: load one catalog sheet and blit one cell through its own `VisualObject`, anchor from the catalog, whole pixels, optional opacity. Also owns `reducedMotion()`, `rowApplies()` (island and world gate), `lampSpot()`, and `shareBase()` (the attach, clock and reduced-motion boilerplate the guidance objects share, installed on each prototype) (the game's reduced-motion flag or the system setting, same as `CameraLookAhead`; the default-on flash-safety option does not freeze the art).

## Catalog (js/data/field-guidance.js) and precache
Sheets (path, cell, frames, fps, anchor), placements, fade and lift numbers. `precache` lists every catalog sheet; `sw.js` reads it with `importScripts`, the same way it reads the foe and backdrop catalogs. Smoke checks the PNG sizes match cell x frames, the precache is exactly the catalog, v2 is the breadcrumb version and v1 is kept, the five loop lengths differ (the bloom is a still), each object has exactly one attach site, and none of the files draws with code.
