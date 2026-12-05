# Object gate: Act 1 guidance pass, PR 1 (v0.4.43)

Two new objects, one data catalog. No art in this PR: landmark, breadcrumb and
signifier art is requested from Game Art & Motion and ships as PR 2 objects.

Kenmi tile art is licensed and must stay private. This repo is public, so
multi-frame strips (they show Emberhold's Kenmi tiles) are kept on the box
under `/workspace/shardfall-guidance/` and are not committed.

## DashForgiveness (js/field/dash-forgiveness.js)
1. Owner object: `DashForgiveness`, instance `game.dashForgiveness` (built in `Game.init`).
2. One job: make the field dash forgiving. It keeps a dash tap for `bufferMs` (120) when the dash is not ready, and stretches a dash that would end in a gap by up to `edgeSlackPx` (24) so a slightly early tap reaches the far lip, only over a gap the same dash already crosses from the lip. `applyReach(p, baseReach, reach)` sets `dashReach`, `dashT`, and i-frames so a stretched dash keeps the same speed and stays invulnerable for the whole crossing. Lifecycle: create in `Game.init` → `attach(game)` → `ask()` once per field frame and `reachFor()` / `applyReach()` once per dash → `destroy()`. It never draws. `nowMs()` is a method (tests stub it). Numbers come from data only; a missing value throws after `console.error`.
3. Own file + single attach point: `js/field/dash-forgiveness.js`; attaches in `js/sim.js` only (`SF.updatePlayer` tap, `SF.startDash` reach and timers). Constructor shell is a counted assign in `js/data.js`.
4. Does not change: dash speed, base reach, Long Step, Shardstep, aim assist, cooldown values, walking, combat, art. No route opens that a lip-perfect dash could not already reach (smoke samples every 48 px x 16 angles x 3 dash kinds). A stretched dash lasts longer (`dashT` and i-frames grow with reach); that timer math lives on this object.

## CameraLookAhead (js/field/camera-look-ahead.js)
1. Owner object: `CameraLookAhead`, instance `game.cameraLookAhead`.
2. One job: lead = velocity × `leadS` (0.3 s), capped at `maxLeadPx` (48), smoothed with `1 - exp(-k·dt)` (k 6), 0 under reduced motion. Lifecycle: create in `Game.init` → `attach(game)` → `offset(player, dt)` each play follow frame → `reset()` on teleport, reduced motion, or any non-follow camera branch (cutscene, reveal, Cantor, title, debug, depart, epilogue) → `destroy()`. It never draws. A missing data number fails closed (lead 0) after `console.error`.
3. Own file + single attach point: `js/field/camera-look-ahead.js`; attaches in `SF.updateCamera` (default follow branch only).
4. Does not change: cutscene, reveal pan, depart, epilogue, Cantor, title or debug cameras; island-edge clamp; camera follow rate (5.2); shake.
   Changed on purpose: the old fixed 26/18 px facing offset is gone. If the object is missing, `updateCamera` logs and stays centered on the player. Standing still is centered.

## SF.FieldFeelData (js/data/field-feel.js)
All the numbers above, plus the dash cooldowns and aim-assist angle that were `SF.DASH_CD`, `SF.DASH_CD_PLUS`, `SF.DASH_ASSIST_ANGLE` in `js/data.js` (moved, values unchanged). OO-AUDIT stays 5142 (data.js: three assigns out, three counted shells in). `Game.init` logs `console.error` if this catalog is present and either object failed to build (core-only harnesses have no catalog, so they stay quiet).
