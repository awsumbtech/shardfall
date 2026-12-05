# Shardfall OO migration: inventory and conversion order

## Audit gate

`tools/oo-audit.mjs` is the machine check for this order. It counts code-drawn visual call sites in `js/`, `css/`, and `index.html` (canvas drawing, including `clip()` and `ctx["fillRect"]`, CSS gradients, box-shadow, clip-path, and filter, and JS assignments that install a gradient, box-shadow, or clip-path through `style.background`, `style.boxShadow`, or `style.cssText`), plus non-object signals: top-level names leaked onto `window`, `SF.*` assignment sites, and `SF` functions defined in more than one file. Diagnostics listed in A13 stay out through `tools/oo-audit-allow.json`. Each allowlist entry cites the doc row and a reason. Scroll-fade masks (Part E item 10) are allowlisted with them.

Run it from the repo root:

```bash
node tools/oo-audit.mjs
node tools/oo-audit.mjs --against-ref origin/main
node tools/oo-audit.mjs --write-baseline
```

`node tools/smoke.mjs` runs the audit and `tools/oo-audit-tamper.mjs` (`OoAuditTamper`). On a pull request, `.github/workflows/ci.yml` fetches `main` and runs `node tools/oo-audit.mjs --against-ref origin/main`. That mode loads `git show <ref>:tools/oo-baseline.json` and fails if any per-file or per-category count in the working baseline or in the live counts is above that ref. A ref that has no baseline file yet is the first baseline and is allowed. When `origin/main` already contains `tools/oo-audit.mjs`, CI also runs that copy against the pull-request tree (`git show origin/main:tools/oo-audit.mjs` into a temp file, then `--against-ref origin/main`), so the pull request cannot weaken the script it is judged by. The first run is allowed only after `git rev-parse --verify origin/main` succeeds and `git ls-tree --name-only origin/main tools/oo-audit.mjs` is empty. Any other git error fails the step. A pull request can still edit `.github/workflows/ci.yml` itself. That is a GitHub `pull_request` limit: the workflow that runs is the one in the pull request. Reviewers must treat any change to `ci.yml` or `tools/oo-audit.mjs` as a gate change that needs explicit sign-off. The Pages workflow still runs the plain audit before a `main` deploy. The existing `tools/check-site.mjs` steps are unchanged.

A bracket whose text is a drawing method is counted (`ctx["fillRect"]` and `` ctx[`fillRect`] ``). `ctx[name]` is a known gap when `name` is a variable. `style.clipPath` and `setProperty("clip-path")` are counted when the property name is a string literal that installs a path, shadow, or gradient. `setProperty(name, ...)` is a known gap when `name` is not a string literal.

The committed baseline is `tools/oo-baseline.json` (v0.4.36, step 2b):

| Signal | Count |
|---|---|
| Visual call sites | 4044 |
| Leaked window names | 165 |
| SF members assigned | 673 distinct (895 sites) |
| SF functions defined in more than one file | 43 |
| **OO-AUDIT remaining** | **5147** |

Step 2b (v0.4.36) took the total from 5154 to 5147: `SF.draw` is no longer patched in two files (redefined 44 to 43), `js/battle/draw.js` lost `var baseDraw` (leaked 166 to 165) and its `SF.draw` / `SF.BattleUI` assigns, `js/main.js` lost `SF.noteOverlayPaint`, `SF._paintedOverlay`, and `SF._overlayPaintAt` (and gained `SF.SceneRouter`), and `js/input.js` lost its `SF._overlayPaintAt` reset.

`OO-AUDIT` total = visual + leaked names + SF assignment sites + multi-file SF functions. The goal is `OO-AUDIT: 0 remaining`.

Rule: each conversion PR must lower the count and update the baseline (`node tools/oo-audit.mjs --write-baseline`). A count that rises fails the audit. A count that falls still passes, and the tool prints a hint to rewrite the baseline. `--write-baseline` will not record a rise.

Status: draft for `docs/OO-MIGRATION.md`. The inventory below is a read-only audit of the game. PR 1 adds this gate and leaves play and pictures unchanged.

- Source: `awsumbtech/shardfall` main @ `e519f5ec34f68ab5f90210541cc6da3546d20ab0` (v0.4.33, merge of PR #54, 2026-11-12 8:07 PM ET).
- Order (Brian, 11:56 PM ET, Nov 12, via Chief of Staff): convert all of Shardfall to objects with real image art before any feature, dialogue or wording work. "Not just art, all of it object oriented."
- Live atlas checked: `https://awsumbtech.github.io/shardfall/assets/atlas/manifest.json` has 96 entries (Kenmi hero, Emberhold tiles, Emberhold props, smoke, `ground.fx`).

## Rules this doc measures against

1. **One object per visual.** Every character, NPC, foe, prop, effect, flash, UI piece, screen and system is its own class or object, in its own file, with one job, one attach point (`attach(parent)`), and a clear lifecycle (`create → attach → update(dt) → draw(ctx) → destroy`).
2. **Real image art only.** An object draws a PNG sprite or sheet (PixelLab/PixelDoll, AI-generated, Kenmi, or sheets from Game Art & Motion). Banned as art: canvas `fillRect`/`arc`/paths/gradients/shadows, per-pixel painting (`putImageData`, palette grids), CSS gradients/box-shadow/clip-path/masks/conic shapes, tints, recolors, filter or composite tricks, and white flashes.
3. **Not art:** plain text (names, damage numbers, logs), layout boxes, and diagnostics (listed separately in A13, now in the archive).

## Method

- Grep (all of `js/`, `css/style.css`, `index.html`, `tools/`): `getContext, fillRect, strokeRect, arc(, beginPath, lineTo, bezierCurveTo, quadraticCurveTo, create(Linear|Radial)Gradient, shadowBlur, shadowColor, globalCompositeOperation, .filter =, globalAlpha, putImageData, createImageData, OffscreenCanvas, ellipse(, .fill(), .stroke(), createPattern`, plus CSS `gradient(, box-shadow, clip-path, text-shadow, filter:, conic, mask, ::before/::after`, plus `tint|recolor|flash`.
- Sprite ids were enumerated by loading `js/art/*.js` in Node: **126 code-drawn sprite ids** (`Art.ids()`), **51 code-drawn portraits** (`Art.portraitIds()`), **8 battle backdrops** (`Art.BG_IDS`).
- Function line ranges come from a brace matcher over each file; every `file:line` below is from grep output or a file opened during the audit.

## Headline findings

1. **Almost all art is code.** `js/art/` (core, actors, characters, props, buildings, world, scenes; ~6,900 lines) is a palette-grid pixel painter. It draws every character, foe, portrait, prop, building, ground tile and battle backdrop. `js/assets/registry.js:3-4` says it outright: "A key with no loaded image returns the code-drawn sprite from js/art."
2. **Real art today covers only:** the field hero paper-doll (`kenmi.hero.*`), Emberhold ground tiles (`kenmi.tile.*`), 75 Emberhold prop keys (`kenmi.prop.*`, smoke included), and the ChoiceBox panel and cursor (`assets/ui/`). Kenmi is wired for Emberhold only (`js/props/decorlayer.js:10-11`, `js/draw/terrain.js:973-975`). Every other island, all battles, all portraits and all NPCs are code art.
3. **There are two fallback layers under the code art.** Primitive canvas drawings (`SF.drawMaren`, `SF.drawProp`, `SF.drawWorldFoe`, and others) run when `Art` is missing. Both layers have to go.
4. **Flashes and tints still on main:** battle white hit box (`js/battle/stage.js:300-346`), field foe hurt bloom (`js/draw/actors.js:487-498`), baked hurt white-out (`js/art/actors.js:1377-1384`), CSS red hurt vignette (`css/style.css:125-132`), runtime cold-lamp recolor of a Kenmi sprite (`js/props/renderer.js:17-45`).
5. **Structure:** `tools/oo-audit.mjs` on this tree (v0.4.36, step 2b) counts 673 distinct `SF.*` members, 895 assignment sites, 43 `SF` functions defined in more than one file, and 165 leaked window names (OO-AUDIT 5147). Before step 2b (v0.4.35, step 2a) it was 676 / 900 / 44 / 166 (OO-AUDIT 5154); before step 2a (v0.4.34) it was 684 distinct members and 908 sites (OO-AUDIT 5162). The hand pass had said 39 multi-file functions and ten files. The ten files are the ones that leak the most names (`js/dialogue.js`, `js/music.js`, `js/ui/choice-box.js`, `js/sfx.js`, `js/menu/field.js`, `js/title.js`, `js/feel.js`, `js/art/core.js`, `js/audio.js`, `js/ui.js`). The leaked count (165 now) is every top-level `var` and `function`, plus a top-level `window.Name =`, in every classic script, including `var SF` once per file. The multi-file count was 44 (the hand pass's 39 plus the `SF[name] = wrapped` list in `js/input.js`); step 2b removed `draw`, so it is 43.

## Counts

| Category | Rows |
|---|---|
| character | 3 |
| character (foe) | 14 |
| NPC | 19 |
| prop | 15 |
| prop (building) | 19 |
| terrain | 5 |
| effect | 19 |
| effect (alpha) | 1 |
| flash | 4 |
| flash/tint | 1 |
| sky-lighting | 9 |
| sky-lighting (backdrop) | 8 |
| UI | 23 |
| **Total artwork rows** | **140** |
| Diagnostic (separate, not artwork) | 7 |

Rows = one visual each. Sprite ids folded into a row are listed in that row.

## Part A and Part C (archived)

The A0-A13 inventory of code-drawn visuals and the Part C conversion order moved to [`docs/archive/OO-MIGRATION-inventory-and-order.md`](archive/OO-MIGRATION-inventory-and-order.md). The A13 diagnostics list referenced by `tools/oo-audit-allow.json` is there too.

## Part B: non-object code paths

### B0. What is already object-shaped (keep; tighten)

| Object | File | Notes |
|---|---|---|
| `ChoiceBox` | `js/ui/choice-box.js` | Real art (9-slice PNG). Leaks 18 top-level names (`SPEC`, `cssText`, `openBox`, ...) because the file has no IIFE. |
| `AssetLoader`, `AssetManifest`, `AssetRegistry`, `SpriteSheet`, `Animator`, `SpriteRenderer`, `LayeredSprite`, `HandCrystal` | `js/assets/*.js` | One job each. `AssetRegistry.codeCanvas` (`js/assets/registry.js:96`) and `SpriteRenderer.drawCode` (`js/assets/renderer.js:32`) are the code-art bridge to delete. |
| `PropRegistry`, `PropRenderer`, `FenceStrip`, `PropGrid`, `RectFootprint` | `js/props/*.js` | Good shape. `recolorCold` is a banned tint (L3). |
| `TmjMap`, `TileMapRenderer` | `js/tiles/tmjmap.js`, `js/tiles/renderer.js` | Good shape; extend to every island. |
| `BattleEvents`, `BattleFormula`, `BattleState`, `BattleTimeline`, `EnemyAI`, `BattleRewards`, `BattleFeel`, `ActionResolver`, `BattleRenderer` | `js/battle/*.js` | Singleton object literals, one job each. Acceptable. |
| `Music`, `Haptics`, `Sfx` | `js/music.js`, `js/haptics.js`, `js/sfx.js` | Objects exist, but files leak 20 / 2 / 12 top-level names. |

### B1. Loose globals and patch chains

| Problem | file:line | Proposed owner (file) | One job | Lifecycle |
|---|---|---|---|---|
| 673 `SF.*` members on one global bag (895 sites; v0.4.35 was 676 / 900, v0.4.34 was 684 / 908) | every file; worst: `js/cinder.js` (85), `js/world.js` (79), `js/sim.js` (60), `js/menu/field.js` (58), `js/ui.js` (49), `js/draw/terrain.js` (48), `js/data.js` (41) | `Game` composition root in `js/core/game.js`; `window.SF` stays a read-only facade for QA tools (`js/draw/deps.js:5-6` says the tools need it) | Build and hold the object graph | created once in `boot`, never destroyed |
| `SF.state` is a plain bag built in one 115-line function, then patched by battle | `js/sim.js:52-166`; `js/battle/battle.js:537-546` | `GameState` in `js/core/game-state.js` | Hold save-able state; no behaviour | `GameState.fresh()` / `fromSave()` / `toSave()` |
| `SF.update` patched 3 times | `js/sim.js:1512-1586`, `js/world.js:929-938`, `js/battle/battle.js:587-606` | `GameLoop` in `js/core/game-loop.js` with an ordered `systems[]` list | Tick systems in order | `start()`, `stop()` |
| `SF.syncUI` patched 3 times | `js/ui.js:377-599`, `js/world.js:1490-1499`, `js/menu/field.js:434-442` | each widget owns `sync(state)`; `UiRoot` in `js/ui/ui-root.js` calls them | Fan out one sync | per frame |
| `SF.bindUI` 2x, `SF.pauseGame` 2x | `js/ui.js:131-325`, `js/world.js:1482-1485`; `js/ui.js:56-65`, `js/menu/field.js:419-432` | each widget binds its own DOM in `attach()` | | |
| Interaction chain: `actionFor`, `tryInteract`, `coachLine` (3x), `objectivePoint`, `secretVisible`, `questText` | `js/sim.js:827-851, 900-916, 940-996, 883-898, 277-284`; `js/world.js:808-867, 1011-1017`; `js/cinder.js:515-546`; `js/data.js:250-258` | `Interactor` in `js/world/interactor.js`; `Objective` in `js/quest/objective.js`; quest providers registered per island | Pick the nearest action and run it / answer the current goal | attached per island mount |
| Island chain: `mountIsland` (3x), `lampIsLit`, `loadEnemies`, `snapshotEnemies`, `startVoyage`, `updateVoyage`, `npcHidden` | `js/cinder.js:113-129, 145-190, 245-286`; `js/props/decorlayer.js:128`; `js/tiles/adopt.js:509`; `js/world.js:869-977`; `js/content/maps/towns.js:272-280` | `IslandRegistry` in `js/world/island-registry.js` + `Island` objects; `Voyage` in `js/world/voyage.js` | Mount/unmount one island's objects | `mount(id)` / `unmount()` |
| Walk test defined 6x, zone test 4x | `SF.walkable`: `js/data.js:212`, `js/content/maps/v2layout.js:92, 825`, `js/content/maps/towns.js:293`, `js/tiles/adopt.js:87`, `js/vaultgate.js:50`; `SF.zoneAt`: `js/data.js:227`, `js/content/maps/v2layout.js:103`, `js/tiles/adopt.js:96`, `js/vaultgate.js:55` | `Walkability` in `js/world/walkability.js` composed of layers (`TileLayer`, `TownWalls`, `VaultGate`, `ShapeLayer`) | Answer "can a foot stand here" | rebuilt on island mount |
| Battle patches field functions | `js/battle/battle.js:535-651` (`fresh`, `makeEnemies`, `updateEnemy`, `damageEnemy`, `killEnemy`, `startSwing`, `applySwing`, `dashSing`, `update`, `updatePlayer`, `consumeAttack`, `buyUpgrade`) | `BattleBridge` in `js/battle/battle-bridge.js` subscribing to field events | Start a battle from field contact | installed once |
| `SF.drawActor` 2x, `SF.drawPropArt` 2x, `SF.drawChest` 2x | `js/draw/actors.js:100`, `js/world.js:377-407`; `js/draw/props.js:5`, `js/props/decorlayer.js:112-116`; `js/world.js:527`, `js/props/decorlayer.js:119-123` | visual objects (Part A owners) | | |
| **Done in step 2b (v0.4.36):** `SF.draw` 2x (field draw in `js/draw.js`, battle wrapper with `var baseDraw` in `js/battle/draw.js`), plus the title branch inside the field draw | was `js/draw.js:5-18`, `js/battle/draw.js:32-46` | `SceneRouter` in `js/core/scene-router.js` (`game.scenes`). `SceneRouter.prototype.draw` (`js/core/scene-router.js:86`) picks battle, title, or field and calls that screen's own drawer: `SF.drawBattle` (`js/battle/draw.js:6`), `SF.drawTitleScene` (`js/title.js:110`), or `SF.drawField` (`js/draw.js:6`, the old field draw, renamed). `SF.draw` and `SF.BattleUI` / `SF.Battle.UI` are gone. The frame loop calls `game.scenes.draw()` (`js/core/game.js:111`, `:122`) | Pick the screen that paints | created in `Game.init`, lives as long as the Game root |
| **Done in step 2b (v0.4.36):** scene/mode switching: `state.mode` written directly at 45 sites in 9 files (`js/ui.js` 11, `js/world.js` 11, `js/cinder.js` 8, `js/menu/field.js` 5, `js/dialogue.js` 3, `js/sim.js` 3, `js/battle/battle.js` 2, `js/input.js` 1, `js/main.js` boot 1) | every caller now calls `SF.game.scenes.go(name[, state])` | `SceneRouter.prototype.go` (`js/core/scene-router.js:64`) is the one write of `state.mode`; it keeps a bounded transition history (16) for QA. `tools/smoke.mjs` (`runOo03Checks`) fails on any `.mode =` write in `js/` outside the router | Own which scene is active | as above |
| **Done in step 2b (v0.4.36):** overlay first-paint stamp `SF.noteOverlayPaint` with `SF._paintedOverlay` / `SF._overlayPaintAt` | was `js/main.js:41-54`, `js/input.js:371` | `SceneRouter.prototype.notePaint` (`js/core/scene-router.js:112`), fields `game.scenes.paintedKey` / `game.scenes.paintAt`; the press gate in `js/input.js:463`, `:475` reads them. `SF._overlayKey` stays with the press gate (step 14) | Stamp the first paint of an overlay scene | per frame, after draw |
| Leaked top-level names (classic scripts, no IIFE) | `js/dialogue.js` (30), `js/music.js` (20), `js/ui/choice-box.js` (18), `js/sfx.js` (12), `js/menu/field.js` (12), `js/title.js` (8), `js/feel.js` (8), `js/art/core.js` (6), `js/audio.js` (5), `js/ui.js` (4) | wrap each file; export one object | | |

### B2. God-files and their split

| God-file (LOC) | Section (file:line) | Proposed owner object (file) | One job | Lifecycle |
|---|---|---|---|---|
| `js/sim.js` (1657) | 6-50 | `FoeSpawner` (`js/world/foe-spawner.js`) | Build field foes from spawns | per island mount |
| | 52-166 | `GameState` (`js/core/game-state.js`) | Fresh state | once / on new game |
| | 168-180, 188-193 | `NoticeQueue` (`js/ui/notice-queue.js`) | Toasts, banners, hints | update(dt) |
| | 182-186, 1432-1487 | `Camera` (`js/world/camera.js`) | Follow, shake, bounds | update(dt) |
| | 195-236, 1282-1305 | `ParticleSystem` (`js/fx/particles.js`) | Spawn/age particles, floaters, ghosts | update(dt), draw |
| | 238-258 | `Progression` (`js/rules/progression.js`) | XP to level | on XP gain |
| | 260-284, 1047-1093 | `PickupSet` + `Pickup` (`js/world/pickup.js`) | Collect pickups | per island |
| | 286-371, 402-433 | `FieldCombat` (`js/hero/field-combat.js`) | Swing, damage, hurt | update(dt) |
| | 373-400 | `FallRescue` (`js/hero/fall-rescue.js`) | Rescue the hero from the sky | on fall |
| | 435-710 | `Dash` (`js/hero/dash.js`) | Dash rules, landing, holds | update(dt) |
| | 765-851, 918-996 | `Interactor` (`js/world/interactor.js`) | Nearest action + run it | update(dt) |
| | 855-916 | `Objective` (`js/quest/objective.js`) | Current goal + coach line | on flag change |
| | 998-1045 | `Cutscene` (`js/scene/cutscene.js`) | Play/skip a cutscene | start/finish |
| | 1095-1251 | `FoeBrain` (`js/actors/foe-brain.js`) per `FieldFoe` | Steer one foe | update(dt) |
| | 1307-1430 | `Hero` (`js/hero/hero.js`) | Move the hero | update(dt) |
| | 1253-1280, 1489-1586 | `GameLoop` systems | Tick order | start/stop |
| | 1588-1657 | `WorldAudit` (`tools/` or `js/dev/world-audit.js`) | QA audit | dev only |
| `js/world.js` (1501) | 16-45 | `Destinations` (`js/world/destinations.js`) | Island unlocks | static |
| | 47-125, 263-269, 1307-1317 | `Inn` + `InnPanel` (`js/world/inn.js`, `js/ui/inn-panel.js`) | Rest/heal | open/close |
| | 127-220, 1403-1433 | `Chest` + `ChestPanel` | Open a chest, show loot | open/close |
| | 222-261, 1251-1305 | `Shop` + `ShopPanel` | Buy/sell | open/close |
| | 271-306, 1319-1327 | `WorldEvents` + `NoticePanel` | Raise events, show notices | |
| | 308-337 | `SeaEncounter` (`js/world/sea-encounter.js`) | Roll a sea fight | on voyage |
| | 339-629 | Part A visual owners (actors, foes, props, chests, extras) | | |
| | 631-720 | `Collision` (`js/world/collision.js`) | Solids, feet, occupancy | per island |
| | 722-789 | `Checkpoint` (`js/world/checkpoint.js`) | Remember/place at checkpoint | |
| | 982-1008 | `BattleBridge` (`SF.Battle.applyLoss` lives here today) | Apply a loss | |
| | 1021-1131 | `WorldAudit` | QA | dev only |
| | 1142-1249, 1329-1401 | `Portrait`, `SailChart`, `ItemIcon` (Part A U16-U18) | | |
| | 1435-1499 | each panel's `attach()` | | |
| `js/cinder.js` (1175) | 8-112 | `IslandRegistry` data | Island records | static |
| | 113-293 | `Voyage` (`js/world/voyage.js`) | Travel between islands | start/finish |
| | 295-304 | `Checkpoint` | | |
| | 306-356 | `HandShop` (`js/world/hand-shop.js`) | Upgrade purchase | open/close |
| | 358-546 | `CinderQuest` (`js/quest/cinder-quest.js`) | Cinderveil goals | per island |
| | 557-720 | `cinderNode` routing → dialogue content (`js/content/dialogue/cinderveil.js`) | | |
| | 722-774 | `CantorActor` (`js/actors/cantor-actor.js`) | Park/approach/walk Cantor | scene |
| | 776-885 | `IlsaActor` (`js/actors/ilsa-actor.js`) | Ilsa's ridge walk | scene |
| | 887-1175 | `Act1Epilogue` (`js/scene/act1-epilogue.js`) | Quay, depart, act card, epilogue | scene |
| `js/dialogue.js` (1049) | 36-149, 161-175 | `DialogueScript` (`js/dialogue/dialogue-script.js`) | Filter lines/choices by flags | pure |
| | 30-34, 177-194 | `DialogueEvents` | Fire `onEnd` events | |
| | 213-524 | `DialogueRunner` (`js/dialogue/dialogue-runner.js`) | Step a conversation | start → finish |
| | 454-498 | delete (legacy choice input; `ChoiceBox` owns input) | | |
| | 526-909 | `Portrait` (`js/ui/portrait.js`) | Draw one portrait | attach to a canvas |
| | 911-980 | `DialogueBox` (`js/ui/dialogue-box.js`) | Paint the dialogue DOM | open/close |
| | 982-1014 | `EndCard` (`js/ui/end-card.js`) | Show/dismiss the act card | |
| `js/ui.js` (636) | 10-54, 148-195 | `SettingsPanel` (`js/ui/settings-panel.js`) | Settings | open/close |
| | 56-75 | `PauseMenu` (`js/ui/pause-menu.js`) | Pause/resume | |
| | 77-86 | `NewsPanel` | Patch notes | |
| | 88-100 | `ConfirmModal` | Yes/no | |
| | 102-129 | `TitleScreen` (`js/ui/title-screen.js`) | New/continue | |
| | 131-325 | each widget's `attach()` | | |
| | 339-375 | `CoachHint`, `PlaceBanner` | | |
| | 377-599 | each widget's `sync()` | | |
| | 601-618 | `ScrollFade` | | |
| `js/input.js` (614) | 21-54 | `GamepadInput` (`js/input/gamepad.js`) | Poll the pad | update |
| | 56-142 | `MoveInput` | Read move + consume actions | update |
| | 144-316 (stick, buttons, keys) | `Stick`, `ActionButton`, `KeyboardInput` | | attach/detach |
| | 373-545 | `PressGate` (`js/input/press-gate.js`) | Swallow stale presses on overlays | |
| `js/main.js` (219) | 27-73 | `AssetBoot` | Load atlases/maps | once |
| | 75-121 | `GameLoop` | RAF loop | start |
| | 131-217 | `Viewport` (`js/core/viewport.js`) | Size + rotate gate | on resize |
| `js/grapple.js` (602) | 12-168 | `Grapple` (`js/hero/grapple.js`) | Fire/step the hook | update |
| | 170-329 | `CinderMaw` (`js/actors/cinder-maw.js`) | Boss behaviour | spawn → death |
| | 331-602 | Part A owners | | |
| `js/menu/field.js` (447) | 12-442 | `FieldMenu` (`js/ui/field-menu.js`) | Equip/use items | open/close |
| `js/draw/terrain.js` (1062) | all | delete with T2 (procedural ground) | | |
| `js/content/maps/v2layout.js` (1432) | 92-859 | `EmberholdLayout` (`js/world/layouts/emberhold.js`) | Shapes, routes, terraces | per island |
| | 993-1107 | `EncounterTable` (`js/rules/encounter-table.js`) | Encounter rates/rolls | |
| | 1141-1205 | `HandMeter` / `CarrierAim` | | |
| | 1213-1432 | `WorldAudit` | QA | dev only |
| `js/data.js` (259) | 186-258 | `MathUtil` (`clamp`, `dist`, `mulberry32`) + `Walkability` | | |
| `js/draw/*.js` layers | `SF.SkyLayer` etc. are facades over `SF.drawX` functions | each layer becomes a container that owns its child objects (`SkyBackdrop`, `EntityList`, ...) | Order children | attach per scene |


## Part D: art asks for Game Art & Motion (in PR order)

1. **UI kit** (PR 4-9, 14): window 9-slice (the approved ChoiceBox panel art, `choicebox-panel.png`, is the game-wide window skin); button 9-slice (normal/pressed/selected/disabled); 6 icons 32x32 (speaker on/off, pause, back, talk, dash, grapple); slider thumb 26x26; caret 8x8 2f; stick base 128x128 + knob 56x56; 4 action-button faces (idle/pressed/ready); cooldown wipe 12f; HP/SP bar frame + fill; hurt vignette + plain vignette PNGs.
2. **Glow and shadow** (PR 6-7): glow sprites 16/32/64 px in cyan, gold, rose and violet; cloud/mist/dusk puffs 128-256 px; foot shadows S/M/L; hero foot ring 2f.
3. **Hero FX** (PR 12-13): palm glow 4f, dash trail/afterimage, hand crystal 2f; PR49 (parked until after the OO migration) HitFlash + SlashTrail **replacement source sprites** (already requested).
4. **Pickups** (PR 15-16): shard 16x16 idle 4f, cog, lamp crystal cold/lit/flare 4f each, quest diamond 4f, edge arrow, bobber 4f, interact ring 2f, real unlit Kenmi-style path lamp frame.
5. **Field foes** (PR 18-19, 26): 14 foes; field 4-dir idle/walk + battle idle/attack/cast/hurt/death, portrait 64x64. Regenerate every sheet. The procedural game-art foe and fx sheets are not real art (names differ where a procedural file exists: code `ashling` = file `ashmite`, code `cinderhound` = file `cinderbrute`). No sheet yet for saltwisp, choir_soldier, hush_raider, drowned, stormgull, sentinel, tidewyrm. Also telegraph ring 6f, aim arrow, slam mark, projectile 4f, spark/ember/ash/dust particles, shock ring 6f, 4 element bursts 6f.
6. **Cast** (PR 21-24): Wayfarer battle sheet + portrait; Kestrel and Tamsin field 4-dir + battle + portrait; 18 NPC field sheets (4-dir idle 2f / walk 4f) + portraits; pip_lark duo portrait; 14 icon badges; 10 item icons 16x16; portrait frame.
7. **Battle** (PR 2c, 25-27): 8 layered backdrops, four 480×270 PNGs each (sky opaque, far/mid/floor with alpha), nearest-neighbour, horizon at plate Y 124. Kit path `shardfall/battle/backdrops/<id>/<version>/` (game copy `assets/battle/backdrops/<id>/<version>/`; default v1, saltmere_wreck on v2). Ids: emberhold_meadow, emberhold_scar, cinderveil_ash, ember_vault, saltmere_shore, saltmere_wreck, highspire_road, hush_deck. All 8 are ready. Optional parallax hints 0 / 0.15 / 0.4 / 1.0. Backdrop drift sprites; target bracket 4f; foe name plate 9-slice.
8. **World** (PR 31-35): tilesets and Tiled maps for Cinderveil, Saltmere, Highspire, Gullrock, Drift and towns; prop variants (dead/burnt/charred trees, bush_dead, tuft_dead, basalt, charred log/stump, burnt fences, crate, barrel, signpost, sign, stones); 19 buildings (great lamp unlit/lit, workshop, hut, skiff, stilt, stall, raft, wreck hull, gate arch, ruin, lair, vault door, bench, plank, inn lantern, quay bell, rope bridge, dock deck).
9. **Sky and screens** (PR 36-38, 40): sky plates per island (dusk + lit), cloud layer, hush edge, title key art + logo, voyage scene + sailing skiff 4f, minimap icons 8x8 + per-island map image, sail-chart background + 7 island cards, chimney smoke, hook post, arena cracks decal, rope segment + hook head, ash pool 4f, PWA icon set.
10. **Missing-asset placeholder** (VisualObject hook, step 2a): one real authored image shown when a VisualObject's image is missing or unloaded. Wired through `SF.VisualObject.missingAsset`, with a console error. Never a code-art fallback. Open until Game Art & Motion delivers the art; the hook stays and currently defaults to null (log only).

## Part E: rulings, open questions, and notes

### Settled (Brian's standing rules)

1. **Procedural sprite sheets (E.1, step 18).** The game-art foe and fx sheets (`shardfall/foes`, `shardfall/fx`) are not real art. Regenerate them. Step 18 does not ship those procedural sheets.
2. **`art/fx-tiles.png` (E.2).** Treat it the same way unless it is shown to be authored or generated art. Regenerate it. It is the 64×16 translucent shadow strip used as `ground.fx`. Its provenance is not recorded beyond `tools/ehmap/README.md:9`.
3. **Missing Kenmi atlas (E.4).** If the Kenmi atlas is missing, show a real placeholder image plus an error, and never fall back to code art. The atlas still depends on the deploy key (`.github/workflows/pages.yml`).

### Settled (Chief of Staff call applying Brian's standing rules (Nov 13 9:02 AM ET), not Brian's own words)

1. **SceneRouter is step 2b.** SceneRouter is split out of step 2a as a later PR. Step 2a (PR #56) is the `VisualObject` contract and the `Game` root only.
2. **Version numbers.** PR #56 keeps v0.4.35. v0.4.34 belongs to OO-01. PRs #49, #50, and #51 are parked until after the OO migration (Brian's decision, Nov 14, 2026, relayed by Chief of Staff); do not close, rebase, or build on them. Any rebase of, or build on, #49, #50, or #51 before the OO migration is done is a BLOCK.
3. **VisualObject missing-asset placeholder.** When an image is missing, `VisualObject.missingAsset` shows a real authored placeholder image and also logs an error. It never falls back to code art. The placeholder art does not exist yet: the hook stays, defaults to null and logs only, and it is tracked as an open item waiting on Game Art & Motion for the art (Part D item 10).

### Settled (Brian's own words)

1. **Smoke in CI.** Brian, 9:23 AM ET Nov 13, relayed by Chief of Staff: "Yes, add the smoke test to Shardfall's CI". That covers editing `.github/workflows/ci.yml` to run `node tools/smoke.mjs` on every pull request, after the existing audit and tamper steps, and nothing else in `ci.yml`. The existing audit steps and their fail-closed behavior are unchanged.

### Settled (Brian's decision, Nov 14, 2026 (relayed by Chief of Staff))

1. **Alpha used as a look (E.3, L4).** Opacity fades of real art are allowed, including death fades (X4), see-through tree tops (L4), and invulnerability blink (E6). White flashes and recolors are still banned. A code-drawn colour-fill fade stays blocked; only opacity fades of real image art are allowed. Only opacity on real vignette image art is allowed; the current L2 (red radial-gradient flash) and S4 (radial-gradient darkening) stay blocked until real art replaces them.
2. **ChoiceBox panel as the window skin (step 4).** The approved ChoiceBox panel art (`assets/ui/choicebox-panel.png`) is the game-wide window skin.
3. **PixelLab subscription.** Game Art & Motion may use the PixelLab subscription to regenerate the foe and effect sheets. Subscription generations only; no new purchase.
4. **PRs #49, #50, and #51 are parked** until after the OO migration. Do not close, rebase, or build on them. Any rebase of, or build on, #49, #50, or #51 before the OO migration is done is a BLOCK.

### Pending

Nothing may depend on these until Brian rules.

1. **S5 ScreenFade (plain colour fill vs. art). PENDING.** Full-screen colour-fill fade (`ScreenFade`). Needs ruling: plain colour fill vs. art. A code-drawn colour-fill fade stays blocked; only opacity fades of real image art are allowed. This question is not settled.

### Other notes

1. **Counted publication in `js/main.js` (steps 2a and 2b).** The per-file ratchet treats a new file as 0, so a literal `SF.Game =`, `SF.VisualObject =`, or `SF.SceneRouter =` in `js/core/` would fail `--against-ref origin/main` even when the totals fall. The counted assigns `SF.VisualObject`, `SF.Game`, `SF.SceneRouter` (step 2b, `js/main.js:16`), `SF.BattleBackdrop` (step 2c), and `SF.game` therefore live in `js/main.js`, an existing file with assignment headroom (step 2b moved three overlay-stamp assigns out of it; step 2c folded the repeated `SF._mapSettled` writes into one helper and moved the prop preview onto the asset registry). Methods and statics attach in the objects' own files, which have zero `SF.*` sites. `Game.init` builds the one router as `game.scenes`; there is no `SF.scenes`. This is not a computed key, alias, or scanner-gap trick.
2. **Remaining compatibility shims**, each with a removal step. `SF.defineGame`, `SF.defineVisualObject`, `function bag()`, `host.game = this`, and the silent `if (!game) return` exits were removed in PR #56 / step 2a.

| Shim | Where | Removal step |
|---|---|---|
| `window.SF` compatibility bag | every classic script; `window.SF` stays the QA/read facade | shrinks as members move onto owners; gone when the facade is no longer needed |
| `game.state` / `game.sf` write-through (`SF.state =` in `js/main.js`) | `js/main.js` (counted), accessors on `Game.prototype` | step 10 `GameState` |
| `SF.boot` and `SF.resize` still functions on the bag | `js/main.js` | step 10 `GameLoop` and step 39 `Viewport` |
| `SF.viewW`, `SF.viewH`, `SF.dpr`, `SF.zoom` still on the bag | `js/main.js` resize and draw-layer readers | step 39 `Viewport` |
| `Game.prototype.update` / `Game.prototype.draw` child walkers, unused: the frame loop still calls `SF.update` and draws through `game.scenes` | `js/core/game.js:129-145` | step 10 `GameLoop` (loop switches to the Game walkers, then the bag `SF.update` goes) |
| Screen drawers still on the bag, called by `SceneRouter.draw`: `SF.drawField`, `SF.drawBattle`, `SF.drawTitleScene` (step 2b) | `js/draw.js:6`, `js/battle/draw.js:6`, `js/title.js:110` | `SF.drawTitleScene`: step 37 `TitleBackdrop`; `SF.drawBattle`: step 27 `BattleHud` widgets; `SF.drawField`: when the field layers are object containers (B2 `js/draw/*.js` row, steps 31-38), last in step 41 |
| Voyage still a branch inside the field drawer, not its own screen (step 2b) | `js/draw.js` (`s.mode === "voyage" \|\| s.voyageTalk`) | step 37 `VoyageScene` (router picks it then) |
| `SF._overlayKey` still on the bag; `SceneRouter.notePaint` reads it (step 2b) | `js/input.js` `SF.watchOverlays`; `js/core/scene-router.js:112` | step 14 `PressGate` (the gate hands the key to the router) |
| `SF.flushSheets` QA hook kept; now calls `game.scenes.draw()` (step 2b) | `js/draw.js:66` | when the A13 QA tools retarget to `game.scenes` (step 41) |
| Pause/resume patch chains (`SF.pauseGame` 2x, `SF.resumeGame` 2x) still hold the `pausedFrom` rule and UI side effects; their mode writes go through `game.scenes.go` (step 2b) | `js/ui.js:56-75`, `js/menu/field.js:420-432`, `js/input.js` (`SF[name] = wrapped` list) | step 28 `PauseMenu` |

3. **Fail-closed boot and resize.** `SF.boot` and `SF.resize` throw `Error("Game root is missing")` when the Game constructor or the `SF.game` instance is missing. They no longer return silently.
4. `js/art/buildings.js` is not in `index.html`. `js/art/world.js:308-312` injects it with `document.write`.
5. `chest`/`chest_open` are registered twice (`js/art/world.js:25-50` and `js/art/props.js:857-858`). The later `props.js` registration wins.
6. Sootwing field look mismatch: `SF.FOE_LOOK.sootwing.sprite = "ashling"` (`js/content/maps/kinds.js:22`) and `SF.KIND_SPRITE.sootwing = "sootwing"` (`js/draw/actors.js:339`).
7. Function ranges come from a brace matcher. Character/foe data ranges run from one registration to the next. Spot checks matched the files.
8. The Nov 9 coded-art inventory was not found on disk (`/workspace/pr49-51-review/` holds only REVIEW.md and FX-ASSET-SPEC) or in this session's records, so it could not be cross-checked.
9. Not counted as art: canvas text (names, damage numbers, logs), `text-shadow` on text, scroll-fade masks (`css/style.css:1516-1528`).
