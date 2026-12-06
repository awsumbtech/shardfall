import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const FIELD_DRAW = [
  "js/draw/deps.js",
  "js/draw/field.js",
  "js/draw/sky.js",
  "js/draw/terrain.js",
  "js/draw/props.js",
  "js/draw/actors.js",
  "js/draw/pickups.js",
  "js/draw/entities.js",
  "js/draw/guides.js",
  "js/draw/effects.js",
  "js/draw/minimap.js",
  "js/draw.js"
];
const BATTLE_DRAW = [
  "js/battle/gfx.js",
  "js/battle/stage.js",
  "js/battle/hud.js",
  "js/battle/input.js",
  "js/battle/draw.js"
];

// The Game root, its SceneRouter, and the BattleBackdrop instance. The
// page boot builds them before any mode change; a vm context with game
// code builds the same root.
const CORE_ROOT = ["js/main.js", "js/core/visual-object.js", "js/core/game.js", "js/core/scene-router.js", "js/data/battle-backdrops.js", "js/battle/battle-backdrop.js", "js/data/battle-foes.js", "js/battle/battle-foe-sprite.js"];

function addGameRoot(box) {
  for (const file of CORE_ROOT) {
    vm.runInContext(fs.readFileSync(file, "utf8"), box, { filename: file });
  }
  const root = new box.SF.Game();
  root.attach(box);
  box.SF.game = root;
  return root;
}

function readSources(files) {
  return files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
}

function readGameVersion(siteRoot) {
  const root = siteRoot || ".";
  const dataJs = fs.readFileSync(path.join(root, "js/data.js"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const ver = dataJs.match(/^\s*SF\.VERSION\s*=\s*"([^"]+)"/m);
  const cache = sw.match(/^\s*var CACHE\s*=\s*"([^"]+)"/m);
  if (!ver) fail("data.js has no SF.VERSION");
  if (!cache) fail("sw.js has no CACHE");
  if (cache[1] !== "shardfall-v" + ver[1]) {
    fail("data.js version " + ver[1] + " does not match sw.js cache name " + cache[1]);
  }
  return ver[1];
}


function attachCatalogPaths(info) {
  info.precache = info.precache || (info.catalog && info.catalog.precache) || [];
  info.areaVersion = function (id) {
    const catalog = info.catalog;
    const row = catalog && catalog.areas && catalog.areas[id];
    return (row && row.version) || (catalog && catalog.version) || "v1";
  };
  info.areaAssetDir = function (id) {
    const catalog = info.catalog;
    const row = catalog && catalog.areas && catalog.areas[id];
    if (row && row.dir) return row.dir;
    return "assets/battle/backdrops/" + id + "/" + info.areaVersion(id) + "/";
  };
  info.areaKitDir = function (id) {
    const catalog = info.catalog;
    const row = catalog && catalog.areas && catalog.areas[id];
    if (row && row.kit) return row.kit;
    return "shardfall/battle/backdrops/" + id + "/" + info.areaVersion(id) + "/";
  };
  info.areaLayerPath = function (id, layer) {
    const catalog = info.catalog;
    const row = catalog && catalog.areas && catalog.areas[id];
    if (row && row.layers && row.layers[layer] && row.layers[layer].path) return row.layers[layer].path;
    return info.areaAssetDir(id) + layer + ".png";
  };
  info.expectedPrecache = function () {
    const layers = ((info.catalog.layers) || []).map((spec) => spec.id);
    const expected = [];
    info.readyIds.forEach((id) => {
      layers.forEach((layer) => expected.push(info.areaLayerPath(id, layer)));
    });
    return expected;
  };
  info.precacheMismatches = function () {
    const expected = info.expectedPrecache();
    const precache = info.precache || [];
    return {
      expected,
      extra: precache.filter((p) => expected.indexOf(p) < 0),
      missing: expected.filter((p) => precache.indexOf(p) < 0)
    };
  };
  return info;
}

function provePrecacheRejectsExtraV1(readCatalog, failFn, siteRoot) {
  const extra = "assets/battle/backdrops/saltmere_wreck/v1/mid.png";
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "oo08-precache-"));
  const destData = path.join(dest, "js/data");
  fs.mkdirSync(destData, { recursive: true });
  const src = fs.readFileSync(path.join(siteRoot, "js/data/battle-backdrops.js"), "utf8");
  fs.writeFileSync(path.join(destData, "battle-backdrops.js"), src + "\n" +
    "(function (root) {\n" +
    "  var data = (root.SF || {}).BattleBackdropData;\n" +
    "  if (data && data.precache) data.precache.push(\"" + extra + "\");\n" +
    "})(typeof window !== \"undefined\" ? window : self);\n");
  const tainted = readCatalog(dest);
  const mismatch = tainted.precacheMismatches();
  try { fs.rmSync(dest, { recursive: true, force: true }); } catch (err) {}
  if (mismatch.extra.indexOf(extra) < 0) {
    failFn("precache exact check did not catch a re-added wreck v1 path");
  }
}

function readBackdropCatalog(siteRoot) {
  const dataFile = path.join(siteRoot || ".", "js/data/battle-backdrops.js");
  if (!fs.existsSync(dataFile)) fail("missing " + dataFile);
  const box = { window: null, self: null };
  box.window = box;
  box.self = box;
  vm.runInContext(fs.readFileSync(dataFile, "utf8"), vm.createContext(box), { filename: dataFile });
  const catalog = box.SF && box.SF.BattleBackdropData;
  if (!catalog || !Array.isArray(catalog.ids) || !catalog.ids.length) fail("catalog lists no areas");
  if (!catalog.areas || !catalog.defaultId) fail("catalog is missing areas or defaultId");
  if (catalog.ids.indexOf(catalog.defaultId) < 0) fail("catalog defaultId is not in ids");
  const readyIds = [];
  const unreadyIds = [];
  for (let i = 0; i < catalog.ids.length; i++) {
    const id = catalog.ids[i];
    const row = catalog.areas[id];
    if (row && row.ready) readyIds.push(id);
    else unreadyIds.push(id);
  }
  return attachCatalogPaths({ catalog, readyIds, unreadyIds, defaultId: catalog.defaultId, precache: catalog.precache || [] });
}

function markReadyInCatalogSrc(src, id) {
  const readyRe = /var ready = \{([^}]*)\};/;
  const match = src.match(readyRe);
  if (!match) return null;
  if (new RegExp("(^|[,\\s])" + id + "\\s*:").test(match[1])) return src;
  const body = match[1].replace(/\s+$/, "").replace(/,\s*$/, "");
  return src.replace(readyRe, "var ready = {" + body + ", " + id + ": true };");
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function makeFlippedPairSite(dest) {
  const info = readBackdropCatalog(".");
  if (!info.unreadyIds.length) return null;
  const flipId = info.unreadyIds[0];
  const donor = info.readyIds[0] || info.defaultId;
  const layers = ((info.catalog.layers) || []).map((spec) => spec.id);
  fs.copyFileSync("index.html", path.join(dest, "index.html"));
  fs.copyFileSync("sw.js", path.join(dest, "sw.js"));
  if (fs.existsSync("manifest.webmanifest")) {
    fs.copyFileSync("manifest.webmanifest", path.join(dest, "manifest.webmanifest"));
  }
  for (const dir of ["css", "js", "icons", "tools"]) {
    if (fs.existsSync(dir)) copyTree(dir, path.join(dest, dir));
  }
  copyTree(path.join("assets", "ui"), path.join(dest, "assets", "ui"));
  copyTree(path.join("assets", "battle"), path.join(dest, "assets", "battle"));
  const dataFile = path.join(dest, "js/data/battle-backdrops.js");
  const patched = markReadyInCatalogSrc(fs.readFileSync(dataFile, "utf8"), flipId);
  if (!patched || patched.indexOf(flipId + ": true") < 0) fail("future-pair catalog was not marked ready for " + flipId);
  fs.writeFileSync(dataFile, patched);
  const destDir = path.join(dest, info.areaAssetDir(flipId));
  const srcDir = path.join(dest, info.areaAssetDir(donor));
  fs.mkdirSync(destDir, { recursive: true });
  (layers.length ? layers : ["sky", "far", "mid", "floor"]).forEach((layer) => {
    fs.copyFileSync(path.join(srcDir, layer + ".png"), path.join(destDir, layer + ".png"));
  });
  return { dest, flipId, donor, info };
}

function assertBackdropCatalogOnSite(siteRoot) {
  const version = readGameVersion(siteRoot);
  const html = fs.readFileSync(path.join(siteRoot, "index.html"), "utf8");
  if (!html.includes("v" + version)) fail("html version on " + siteRoot);
  const info = readBackdropCatalog(siteRoot);
  const worker = fs.readFileSync(path.join(siteRoot, "sw.js"), "utf8");
  const layers = ((info.catalog.layers) || []).map((spec) => spec.id);
  if (!layers.length) fail("catalog lists no layers");
  if (!info.readyIds.length) fail("catalog has no ready areas");
  info.readyIds.forEach((id) => {
    layers.forEach((layer) => {
      const rel = info.areaLayerPath(id, layer);
      if (!fs.existsSync(path.join(siteRoot, rel))) fail("missing " + rel);
      if (worker.includes('"' + rel + '"')) fail("sw.js hard-codes " + rel);
      if (info.precache.indexOf(rel) < 0) fail("catalog precache omits " + rel);
    });
  });
  info.unreadyIds.forEach((id) => {
    layers.forEach((layer) => {
      const rel = info.areaLayerPath(id, layer);
      if (info.precache.indexOf(rel) >= 0) fail("catalog precaches unready " + rel);
    });
  });
  const mismatch = info.precacheMismatches();
  if (mismatch.extra.length || mismatch.missing.length || (info.precache || []).length !== mismatch.expected.length) {
    fail("catalog precache was not exactly the ready rows' active paths (extra " +
      mismatch.extra.join(", ") + "; missing " + mismatch.missing.join(", ") + ")");
  }
  return info;
}

const shotDir = process.env.SF_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), "shardfall-smoke-"));
fs.mkdirSync(shotDir, { recursive: true });
const childEnv = Object.assign({}, process.env, { SF_SHOTS: shotDir });

const context = {};
context.window = context;
context.console = console;
const store = new Map();
context.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
vm.createContext(context);
for (const file of [
  "js/data.js", "js/data/field-feel.js", "js/field/dash-forgiveness.js", "js/field/camera-look-ahead.js",
  "js/data/skills.js",
  "js/data/items.js",
  "js/data/party.js",
  "js/data/enemies.js",
  "js/data/encounters.js",
  "js/data/battle-backdrops.js",
  "js/content/dialogue/emberhold.js",
  "js/content/dialogue/cinderveil.js",
  "js/content/dialogue/world.js",
  "js/dialogue.js",
  "js/content/dialogue/act1-scenes.js",
  "js/content/dialogue/towns.js",
  "js/audio.js",
  "js/music.js",
  "js/sfx.js",
  "js/save.js",
  "js/sim.js",
  "js/tiles/dashassist.js",
  "js/cinder.js",
  "js/content/maps/kinds.js",
  "js/content/maps/chart.js",
  "js/content/maps/emberhold.js",
  "js/content/maps/cinderveil.js",
  "js/content/maps/saltmere.js",
  "js/content/maps/highspire.js",
  "js/content/maps/gullrock.js",
  "js/content/maps/drift.js",
  "js/content/maps/v2layout.js",
  "js/content/maps/towns.js",
  "js/vaultgate.js",
  "js/grapple.js",
  "js/battle/events.js",
  "js/battle/formula.js",
  "js/battle/state.js",
  "js/battle/timeline.js",
  "js/battle/ai.js",
  "js/battle/rewards.js",
  "js/battle/feel.js",
  "js/battle/resolver.js",
  "js/battle/battle.js",
  "js/battle/renderer.js",
  "js/battle/audio.js",
  "js/menu/field.js",
  "js/draw/deps.js",
  "js/world.js",
  "js/main.js",
  "js/core/visual-object.js",
  "js/core/game.js",
  "js/core/scene-router.js",
  "js/battle/battle-backdrop.js",
  "js/data/battle-foes.js",
  "js/battle/battle-foe-sprite.js"
]) {
  vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
}

const SF = context.SF;
// The page boot builds the Game root (and its SceneRouter) before any mode
// change. This context has no DOM boot, so build the same root here.
const harnessGame = new SF.Game();
harnessGame.attach(context);
SF.game = harnessGame;
const issues = SF.audit();
if (issues.length) {
  console.error(issues.join("\n"));
  process.exit(1);
}
const cinderIssues = SF.auditCinder();
if (cinderIssues.length) {
  console.error(cinderIssues.join("\n"));
  process.exit(1);
}
if (SF.islandId !== "emberhold") {
  console.error("auditCinder did not restore Emberhold");
  process.exit(1);
}

SF.readMove = () => ({ x: 0, y: 0 });
SF.consumeDash = () => false;
SF.consumeAttack = () => false;
SF.consumeInteract = () => false;

function freshPlay() {
  const s = SF.fresh();
  s.mode = "play";
  SF.state = s;
  return s;
}

const s = freshPlay();
s.quest = "gather";
s.shardsHeld = 4;
s.player.x = 12;
s.player.y = 24;
s.player.safeX = 12;
s.player.safeY = 24;
s.flags.kestrelHint = true;
s.flags.cantor_choice = "refuse";
s.flags.asked_maren = "hand";
if (s.enemies[0]) {
  s.enemies[0].alive = false;
  s.enemies[0].hp = 0;
}
const encoded = JSON.parse(JSON.stringify(SF.exportState(s)));
const restored = SF.fresh();
if (!SF.applySave(restored, encoded)) {
  console.error("applySave rejected a v1 save");
  process.exit(1);
}
if (restored.quest !== "gather" || restored.shardsHeld !== 4 || restored.flags.kestrelHint !== true) {
  console.error("save fields did not round-trip", restored.quest, restored.shardsHeld);
  process.exit(1);
}
if (restored.flags.cantor_choice !== "refuse" || restored.flags.asked_maren !== "hand") {
  console.error("dialogue flags did not round-trip", restored.flags.cantor_choice, restored.flags.asked_maren);
  process.exit(1);
}
if (!SF.walkable(restored.player.x, restored.player.y)) {
  console.error("restored position is not walkable", restored.player.x, restored.player.y);
  process.exit(1);
}
if (restored.enemies[0] && restored.enemies[0].alive !== false) {
  console.error("enemy alive did not round-trip");
  process.exit(1);
}
if (SF.applySave(SF.fresh(), { v: 99 })) {
  console.error("bad save version was accepted");
  process.exit(1);
}

SF.saveGame({ silent: true });
const fromDisk = SF.readSave();
if (!fromDisk || fromDisk.shardsHeld !== 4) {
  console.error("localStorage round-trip failed");
  process.exit(1);
}

const fight = freshPlay();
if (SF.startSwing(fight.player)) {
  console.error("the field strike still starts");
  process.exit(1);
}
for (let i = 0; i < 12; i++) SF.update(0.016);
if (fight.mode === "battle") {
  console.error("standing still started a fight");
  process.exit(1);
}
SF.Battle.start("em_wisps", { zoneLevel: 3, bg: "emberhold_meadow" });
if (fight.mode !== "battle" || !fight.battle || fight.battle.id !== "em_wisps") {
  console.error("a meadow fight did not start", fight.mode, fight.battle && fight.battle.id);
  process.exit(1);
}
fight.battle = null;
fight.mode = "play";

const talk = freshPlay();
talk.player.x = SF.NPCS[0].x;
talk.player.y = SF.NPCS[0].y;
SF.tryInteract();
if (talk.mode !== "dialogue" || talk.dialogue.speaker !== "Old Maren") {
  console.error("Maren did not speak");
  process.exit(1);
}
let guard = 0;
let askedHand = false;
let returned = false;
while (talk.mode === "dialogue" && guard < 24) {
  talk.dialogue.lock = 0;
  if (talk.dialogue.phase === "choice") {
    const hand = talk.dialogue.choices.findIndex((c) => c.setFlags && c.setFlags.asked_maren === "hand");
    if (hand >= 0) {
      askedHand = true;
      SF.chooseDialogue(hand);
    } else if (!askedHand) {
      console.error("Maren did not offer the hand question");
      process.exit(1);
    } else {
      returned = true;
      const go = talk.dialogue.choices.findIndex((c) => c.next === "emberhold.maren.intro_go");
      if (go < 0) {
        console.error("Maren did not return to the shard offer");
        process.exit(1);
      }
      const hush = talk.dialogue.choices.findIndex((c) => c.setFlags && c.setFlags.asked_maren === "hush");
      if (hush < 0) {
        console.error("Maren dropped the question that was not asked");
        process.exit(1);
      }
      SF.chooseDialogue(go);
    }
  } else SF.advanceDialogue();
  guard += 1;
}
if (!returned) {
  console.error("Maren's question did not return to the choices");
  process.exit(1);
}
if (talk.quest !== "gather" || !talk.flags.metMaren || !talk.flags.shard_sense || talk.flags.asked_maren !== "hand") {
  console.error("quest did not start", talk.quest, talk.flags);
  process.exit(1);
}

const lamp = freshPlay();
lamp.shardsHeld = 5;
lamp.quest = "gather";
SF.tryLamp();
if (lamp.mode !== "cutscene") {
  console.error("lamp did not start the lighting");
  process.exit(1);
}
SF.update(3.4);
if (!lamp.flags.lampLit || !lamp.player.shardstep || lamp.quest !== "stirring" || lamp.shardsHeld !== 0) {
  console.error("lamp reward missing", lamp.flags.lampLit, lamp.player.shardstep, lamp.quest, lamp.shardsHeld);
  process.exit(1);
}

const calm = freshPlay();
for (let i = 0; i < 180; i++) SF.update(0.016);
if (calm.player.hp < calm.player.maxHp) {
  console.error("the waking stones did not stay safe", calm.player.hp);
  process.exit(1);
}
if (calm.mode === "battle") {
  console.error("the waking stones rolled a fight");
  process.exit(1);
}

const span = SF.circle("span");
const gap = SF.circle("gap");
const dx = gap.x - span.x;
const dy = gap.y - span.y;
const len = Math.hypot(dx, dy);
const lip = {
  x: span.x + (dx / len) * (span.r - SF.WALK_MARGIN),
  y: span.y + (dy / len) * (span.r - SF.WALK_MARGIN)
};
const dash = freshPlay();
dash.player.x = lip.x;
dash.player.y = lip.y;
dash.player.fx = dx / len;
dash.player.fy = dy / len;
dash.player.safeX = lip.x;
dash.player.safeY = lip.y;
SF.startDash(dash.player);
let stepped = 0;
while (dash.player.dashT > 0 && stepped < 30) {
  SF.update(0.016);
  stepped += 1;
}
if (!SF.walkable(dash.player.x, dash.player.y)) {
  console.error("simulated dash from the lip did not land", dash.player.x, dash.player.y);
  process.exit(1);
}

// Act 1 guidance pass (v0.4.43): DashForgiveness and CameraLookAhead.
// The span is the teach gap. A slightly early or slightly late tap still
// crosses, a tap just before the dash is ready is kept, and the camera
// look-ahead is 0 under reduced motion. Values come from SF.FieldFeelData.
{
  const feel = SF.game && SF.game.dashForgiveness;
  const look = SF.game && SF.game.cameraLookAhead;
  const row = SF.FieldFeelData && SF.FieldFeelData.dash;
  const camRow = SF.FieldFeelData && SF.FieldFeelData.camera;
  if (!(feel instanceof SF.DashForgiveness) || !(look instanceof SF.CameraLookAhead)) fail("Game did not build DashForgiveness and CameraLookAhead");
  if (!row || !camRow) fail("SF.FieldFeelData is missing its dash or camera row");
  if (!(row.bufferMs >= 100 && row.bufferMs <= 150)) fail("dash buffer " + row.bufferMs + "ms is not 100-150ms");
  if (!(row.edgeSlackPx > 0) || !(row.cooldownS > 0) || !(row.cooldownPlusS > 0)) fail("dash row is missing slack or cooldowns");
  if (!(camRow.leadS > 0.2 && camRow.leadS < 0.4) || !(camRow.maxLeadPx > 0 && camRow.maxLeadPx <= 64)) fail("camera look-ahead is not small");
  for (const file of ["js/field/dash-forgiveness.js", "js/field/camera-look-ahead.js", "js/data/field-feel.js"]) {
    const src = fs.readFileSync(file, "utf8");
    if (/\bSF\.[A-Za-z_$][\w$]*\s*(=[^=]|\+=|-=)/.test(src)) fail(file + " assigns on SF");
    if (/fillRect|strokeRect|\.arc\(|beginPath|Gradient|shadowBlur|globalCompositeOperation|\.filter\s*=/.test(src)) fail(file + " draws in code");
  }
  const page = fs.readFileSync("index.html", "utf8");
  const worker = fs.readFileSync("sw.js", "utf8");
  for (const file of ["js/data/field-feel.js", "js/field/dash-forgiveness.js", "js/field/camera-look-ahead.js"]) {
    if (!page.includes('src="' + file + '"')) fail("page omits " + file);
    if (!worker.includes('"' + file + '"')) fail("precache omits " + file);
  }

  const y = span.y;
  let edge = span.x;
  while (SF.dashLegal(edge + 1, y) && edge < span.x + 400) edge += 1;
  let lip = edge + 1;
  while (!SF.dashLegal(lip, y) && lip < edge + 400) lip += 1;
  const reach = SF.DASH_REACH;
  if (!(lip - edge > 20 && lip - edge < reach)) fail("teach gap is " + (lip - edge) + "px wide; a base dash must cross it from the lip");
  const keepDash = SF.consumeDash;
  const keepMove = SF.readMove;
  const place = (x, extra) => {
    const st = freshPlay();
    Object.assign(st.player, { x, y, px: x, py: y, safeX: Math.min(x, edge), safeY: y, fx: 1, fy: 0 }, extra || {});
    feel.init();
    return st;
  };
  const runDash = (st, frames) => {
    let n = 0;
    while (n < frames) {
      SF.update(1 / 60);
      n += 1;
      if (st.player.dashId > 0 && st.player.dashT <= 0) break;
    }
    return st.player;
  };
  let taps = 0;
  const tapOnce = () => {
    if (taps <= 0) return false;
    taps -= 1;
    return true;
  };
  SF.consumeDash = tapOnce;

  // Slightly early: 12px before the farthest-back spot a plain dash crosses from.
  const earlyX = lip - reach - 12;
  let st = place(earlyX);
  taps = 1;
  let pl = runDash(st, 30);
  if (!(pl.x >= lip && SF.walkable(pl.x, pl.y))) fail("an early dash tap at the teach gap did not cross (" + pl.x.toFixed(1) + ", lip " + lip + ")");
  if (st.player.hp !== st.player.maxHp) fail("the early teach-gap dash cost heart");
  const keepSlack = row.edgeSlackPx;
  row.edgeSlackPx = 0;
  st = place(earlyX);
  taps = 1;
  pl = runDash(st, 30);
  row.edgeSlackPx = keepSlack;
  if (pl.x >= lip) fail("the early tap crossed with no edge forgiveness, so the early check proves nothing");
  if (!SF.walkable(pl.x, pl.y) || st.player.hp !== st.player.maxHp) fail("a short dash at the teach gap did not settle safely on the near lip");
  // Too early stays short: the stretch is bounded.
  st = place(lip - reach - keepSlack - 10);
  taps = 1;
  pl = runDash(st, 30);
  if (pl.x >= lip) fail("a dash far too early still crossed the teach gap");

  // Slightly late: run at the lip, keep pushing into the gap, then tap.
  st = place(edge - 40);
  SF.readMove = () => ({ x: 1, y: 0 });
  for (let i = 0; i < 40; i++) SF.update(1 / 60);
  if (!(st.player.x > edge - 4 && SF.walkable(st.player.x, st.player.y))) fail("walking did not stop at the teach-gap lip (" + st.player.x.toFixed(1) + ")");
  taps = 1;
  pl = runDash(st, 30);
  SF.readMove = keepMove;
  if (!(pl.x >= lip)) fail("a late dash tap pinned at the teach-gap lip did not cross (" + pl.x.toFixed(1) + ")");
  // Late while the feet already sink just past the lip.
  st = place(edge + 3, { fall: 0.06 });
  taps = 1;
  pl = runDash(st, 30);
  if (!(pl.x >= lip && SF.walkable(pl.x, pl.y))) fail("a late dash tap while sinking past the lip did not cross (" + pl.x.toFixed(1) + ")");

  // Buffer: a tap 100ms before the cooldown ends fires when it ends.
  st = place(edge - 4, { dashCd: 0.1 });
  taps = 1;
  SF.update(1 / 60);
  if (st.player.dashId !== 0) fail("a buffered dash fired while still cooling");
  pl = runDash(st, 40);
  if (pl.dashId !== 1 || !(pl.x >= lip)) fail("a dash tap 100ms before ready was eaten (dashId " + pl.dashId + ", x " + pl.x.toFixed(1) + ")");
  // A tap well before ready is dropped, not fired late.
  st = place(edge - 4, { dashCd: 0.4 });
  taps = 1;
  for (let i = 0; i < 40; i++) SF.update(1 / 60);
  if (st.player.dashId !== 0) fail("a dash tap 400ms early fired late");
  const coolText = (st.toast && st.toast.text) || (st.toasts[0] && st.toasts[0].text) || "";
  if (coolText.indexOf("cooling") < 0) fail("an early dash tap did not say the dash is cooling");
  SF.consumeDash = keepDash;

  // Camera look-ahead: small, frame-rate independent, 0 under reduced motion.
  const keepReduce = SF.reduceMotion;
  SF.reduceMotion = false;
  const leadAt = (fps) => {
    look.reset();
    const p = { x: 1000, y: 300 };
    let out = look.offset(p, 1 / fps);
    // 0.2s of walking, before the lead reaches its cap, so the smoothing
    // itself is what is compared across frame rates.
    for (let i = 0; i < Math.round(fps * 0.2); i++) {
      p.x += 150 / fps;
      out = look.offset(p, 1 / fps);
    }
    return out;
  };
  const l30 = leadAt(30);
  const l60 = leadAt(60);
  const l120 = leadAt(120);
  if (!(l60.x > 5 && l60.x <= camRow.maxLeadPx + 0.01 && Math.abs(l60.y) < 0.01)) fail("look-ahead while walking is " + l60.x.toFixed(2) + "px");
  if (Math.abs(l30.x - l120.x) > 0.5) fail("look-ahead depends on frame rate: " + l30.x.toFixed(2) + " vs " + l120.x.toFixed(2));
  SF.reduceMotion = true;
  const lr = leadAt(60);
  if (lr.x !== 0 || lr.y !== 0) fail("look-ahead is not 0 under reduced motion");
  const camState = freshPlay();
  Object.assign(camState.player, { x: span.x, y: span.y, px: span.x, py: span.y });
  look.reset();
  for (let i = 0; i < 30; i++) {
    camState.player.x += 2.5;
    SF.updateCamera(1 / 60);
  }
  const hw = (SF.viewW || 640) / 2;
  const wantX = SF.clamp(camState.player.x, SF.bounds.x + hw, SF.bounds.x + SF.bounds.w - hw);
  if (Math.abs(camState.camX - wantX) > 0.01) fail("camera led the player under reduced motion (" + camState.camX.toFixed(2) + " vs " + wantX.toFixed(2) + ")");
  // P2-1: at dash speed the lead hits the cap (camera-look-ahead.js cap path).
  SF.reduceMotion = false;
  look.reset();
  const dashSpeed = SF.DASH_SPEED;
  if (!(dashSpeed > 500 && dashSpeed < 600)) fail("DASH_SPEED is " + dashSpeed + ", expected ~562");
  const capP = { x: 1000, y: 300 };
  let capOut = look.offset(capP, 1 / 60);
  for (let i = 0; i < 180; i++) {
    capP.x += dashSpeed / 60;
    capOut = look.offset(capP, 1 / 60);
  }
  const capMag = Math.hypot(capOut.x, capOut.y);
  if (Math.abs(capMag - camRow.maxLeadPx) > 0.01) {
    fail("look-ahead at dash speed (" + dashSpeed.toFixed(1) + " px/s) is " + capMag.toFixed(3) + ", cap is " + camRow.maxLeadPx);
  }

  // P2-2: a jump bigger than teleportPx zeros the lead with no swing, and
  // standing still decays the lead to 0.
  look.reset();
  const jumpP = { x: 1000, y: 300 };
  look.offset(jumpP, 1 / 60);
  for (let i = 0; i < 30; i++) {
    jumpP.x += 150 / 60;
    look.offset(jumpP, 1 / 60);
  }
  if (!(Math.hypot(look.x, look.y) > 5)) fail("look-ahead did not build before the teleport test");
  jumpP.x += camRow.teleportPx + 1;
  const afterJump = look.offset(jumpP, 1 / 60);
  if (afterJump.x !== 0 || afterJump.y !== 0 || look.x !== 0 || look.y !== 0) {
    fail("look-ahead after a " + (camRow.teleportPx + 1) + "px jump is not 0");
  }
  jumpP.x += 150 / 60;
  const afterJumpWalk = look.offset(jumpP, 1 / 60);
  if (afterJumpWalk.x < 0 || afterJumpWalk.x > 8) {
    fail("look-ahead swung after a teleport (" + afterJumpWalk.x.toFixed(2) + ")");
  }
  look.reset();
  const stillP = { x: 1000, y: 300 };
  look.offset(stillP, 1 / 60);
  for (let i = 0; i < 30; i++) {
    stillP.x += 150 / 60;
    look.offset(stillP, 1 / 60);
  }
  if (!(Math.hypot(look.x, look.y) > 5)) fail("look-ahead did not build before the stand-still test");
  let stillOut;
  for (let i = 0; i < 120; i++) stillOut = look.offset(stillP, 1 / 60);
  if (Math.hypot(stillOut.x, stillOut.y) > 0.05) {
    fail("look-ahead did not decay to 0 while standing (" + stillOut.x.toFixed(3) + ")");
  }

  // P3-1: leaving a cutscene, reveal, or Cantor camera resets the lead so
  // the follow cam does not inherit a stale last position.
  look.reset();
  const leaveP = camState.player;
  Object.assign(leaveP, { x: 1000, y: 700, px: 1000, py: 700 });
  camState.mode = "play";
  camState.revealPan = null;
  camState.approach = null;
  for (let i = 0; i < 30; i++) {
    leaveP.x += 2.5;
    SF.updateCamera(1 / 60);
  }
  if (!(Math.hypot(look.x, look.y) > 5)) fail("look-ahead did not build before the camera-reset test");
  const builtLead = { x: look.x, y: look.y, lastX: look.lastX };
  camState.mode = "cutscene";
  SF.updateCamera(1 / 60);
  if (look.x !== 0 || look.y !== 0 || look.lastX != null) {
    fail("look-ahead was not reset in the cutscene camera branch");
  }
  camState.mode = "play";
  leaveP.x = 1000;
  leaveP.y = 700;
  const firstFollow = look.offset(leaveP, 1 / 60);
  if (firstFollow.x !== 0 || firstFollow.y !== 0) {
    fail("look-ahead swung on the first follow frame after a cutscene (" + firstFollow.x.toFixed(2) + ")");
  }
  camState.mode = "play";
  look.x = builtLead.x;
  look.y = builtLead.y;
  look.lastX = 1000;
  look.lastY = 700;
  camState.revealPan = { t: 0, dur: 2 };
  SF.updateCamera(1 / 60);
  if (look.x !== 0 || look.lastX != null) fail("look-ahead was not reset in the reveal camera branch");
  camState.revealPan = null;
  look.x = builtLead.x;
  look.y = builtLead.y;
  look.lastX = 1000;
  look.lastY = 700;
  const keepCantor = SF.cantorWorldPos;
  SF.cantorWorldPos = () => ({ x: 200, y: 200 });
  camState.approach = { kind: "cantor" };
  SF.updateCamera(1 / 60);
  if (look.x !== 0 || look.lastX != null) fail("look-ahead was not reset in the Cantor camera branch");
  camState.approach = null;
  SF.cantorWorldPos = keepCantor;

  // P2-3: stale buffer, and the 120 ms buffer edge.
  if (typeof feel.nowMs !== "function") fail("DashForgiveness.nowMs is not a method");
  const keepNow = feel.nowMs.bind(feel);
  let clock = 10000;
  feel.nowMs = () => clock;
  feel.init();
  feel.lastSeenMs = clock;
  const staleP = { dashCd: 0.05, dashT: 0 };
  if (feel.ask(staleP, true, 1 / 60) === "go") fail("a buffered dash fired while cooling (stale setup)");
  if (!(feel.heldMs > 0)) fail("a dash tap inside the buffer was not kept");
  clock += row.staleMs + 1;
  staleP.dashCd = 0;
  const staleAsk = feel.ask(staleP, false, 1 / 60);
  if (staleAsk === "go" || feel.heldMs !== 0) fail("a buffered dash survived past staleMs (" + staleAsk + ", held " + feel.heldMs + ")");
  // Just inside the buffer: a tap with wait == bufferMs is kept (not
  // "cooling") and, through the normal update loop, fires when ready.
  feel.init();
  clock = 20000;
  feel.nowMs = () => clock;
  const edgeProbe = { dashCd: row.bufferMs / 1000, dashT: 0 };
  const edgeAsk = feel.ask(edgeProbe, true, 1 / 60);
  if (edgeAsk === "cooling" || feel.heldMs <= 0) fail("a tap at exactly bufferMs was dropped");
  feel.init();
  st = place(edge - 4, { dashCd: row.bufferMs / 1000, dashT: 0 });
  taps = 1;
  SF.consumeDash = tapOnce;
  clock += 1000 / 60;
  SF.update(1 / 60);
  if (st.player.dashId !== 0) fail("a tap at exactly bufferMs fired while still cooling");
  if (!(feel.heldMs > 0)) fail("a tap at exactly bufferMs was not kept after the update frame");
  SF.consumeDash = () => false;
  for (let i = 0; i < 12; i++) {
    clock += 1000 / 60;
    SF.update(1 / 60);
  }
  if (st.player.dashId !== 1) fail("a tap at exactly bufferMs did not fire when the dash was ready (dashId " + st.player.dashId + ")");
  // Just outside the buffer: one millisecond past bufferMs is dropped.
  feel.init();
  clock = 30000;
  feel.nowMs = () => clock;
  st = place(edge - 4, { dashCd: row.bufferMs / 1000 + 0.001, dashT: 0 });
  const outAsk = feel.ask(st.player, true, 1 / 60);
  if (outAsk !== "cooling" || feel.heldMs !== 0) fail("a tap 1ms past bufferMs was kept (" + outAsk + ")");
  for (let i = 0; i < 20; i++) {
    clock += 1000 / 60;
    SF.update(1 / 60);
  }
  if (st.player.dashId !== 0) fail("a tap 1ms past bufferMs fired late");
  feel.nowMs = keepNow;
  feel.init();
  SF.consumeDash = keepDash;

  // applyReach owns the stretched dashT / i-frames (P3-4).
  if (typeof feel.applyReach !== "function") fail("DashForgiveness.applyReach is missing");
  const stretch = { iFrames: 0 };
  feel.applyReach(stretch, 90, 114);
  if (Math.abs(stretch.dashT - SF.DASH_TIME * (114 / 90)) > 1e-9 || stretch.iFrames !== stretch.dashT || stretch.dashReach !== 114) {
    fail("applyReach did not grow dashT and i-frames with the stretched reach");
  }

  SF.reduceMotion = keepReduce;
  look.reset();
  console.log("guidance ok: code-world span at y=" + y + " is " + (lip - edge) + "px (live tile strip at y=280 is 73px, tile-collision smoke at y=280 is 60px); early tap " + (edge - (lip - reach - 12)) + "px before the lip crosses; look-ahead 30/60/120fps " +
    l30.x.toFixed(2) + "/" + l60.x.toFixed(2) + "/" + l120.x.toFixed(2) + "px, dash-speed cap " + capMag.toFixed(2) + "px, reduced 0");
}

const guide = freshPlay();
if (!SF.questText(guide).includes("Old Maren")) {
  console.error("opening objective is vague", SF.questText(guide));
  process.exit(1);
}
if (!SF.coachLine(guide).startsWith("Move:")) {
  console.error("opening lesson missing", SF.coachLine(guide));
  process.exit(1);
}
const goal = SF.objectivePoint(guide);
if (!goal || Math.hypot(goal.x - SF.NPCS[0].x, goal.y - SF.NPCS[0].y) > 1) {
  console.error("opening marker is not Maren", goal);
  process.exit(1);
}
guide.player.x = SF.LAMP.x;
guide.player.y = SF.LAMP.y;
guide.shardsHeld = 5;
guide.quest = "gather";
if (SF.actionFor(guide, SF.nearestInteract()).label !== "Place shards") {
  console.error("lamp did not offer Place shards", SF.actionFor(guide, SF.nearestInteract()));
  process.exit(1);
}
guide.shardsHeld = 1;
if (SF.actionFor(guide, SF.nearestInteract()).label !== "Inspect") {
  console.error("a cold lamp should be Inspect");
  process.exit(1);
}

const fall = freshPlay();
const spanC = SF.circle("span");
const gapC = SF.circle("gap");
fall.player.x = (spanC.x + gapC.x) / 2;
fall.player.y = (spanC.y + gapC.y) / 2;
fall.player.px = fall.player.x;
fall.player.py = fall.player.y;
fall.player.safeX = spanC.x;
fall.player.safeY = spanC.y;
fall.player.fall = 0.3;
SF.update(0.02);
SF.update(0.02);
const fallText = (fall.toast && fall.toast.text) || (fall.toasts[0] && fall.toasts[0].text) || "";
if (fallText.indexOf("Try Dash") < 0) {
  console.error("a missed gap did not say to dash", fallText);
  process.exit(1);
}

const shard = freshPlay();
shard.quest = "gather";
SF.collectPickup({ id: "shard-meadow", kind: "shard", x: 55, y: -40 });
const banner = shard.banner || shard.banners[0];
if (!banner || banner.title.indexOf("1 of 5") < 0) {
  console.error("shard pickup was quiet", banner);
  process.exit(1);
}

const required = {
  "emberhold.maren.intro": null,
  "emberhold.maren.waiting": null,
  "emberhold.maren.lamp_lit": "quest_lamp_done",
  "emberhold.kestrel.offer_sail": "open_sail_menu",
  "cinderveil.kestrel.arrive": null,
  "cinderveil.tamsin.cogs_start": "quest_cogs_start",
  "cinderveil.tamsin.cogs_waiting": null,
  "cinderveil.tamsin.grapple_gift": "grant_grapple",
  "cinderveil.hesk.rumor": null,
  "cinderveil.ilsa.trial": "vault_open",
  "cinderveil.maw.prefight": null,
  "cinderveil.maw.defeated": null,
  "cinderveil.lamp.relit": "quest_cinder_lamp_done",
  "cinderveil.cantor.confront": "act1_end"
};
for (const [id, onEnd] of Object.entries(required)) {
  const node = SF.dialogueNodes[id];
  if (!node || !node.speaker || !node.lines || !node.lines.length) {
    console.error("missing dialogue node", id);
    process.exit(1);
  }
  if (onEnd && node.onEnd !== onEnd) {
    console.error("onEnd mismatch", id, node.onEnd);
    process.exit(1);
  }
}
const mawAsk = SF.dialogueNodes["cinderveil.maw.prefight"];
const mawLast = SF.lineText(mawAsk.lines[mawAsk.lines.length - 1]);
if (mawLast !== "Fight the Cinder Maw?") {
  console.error("maw confirm line", mawLast);
  process.exit(1);
}
const mawNarr = mawAsk.lines.map((line) => SF.lineText(line)).join(" ");
if (mawNarr.indexOf("That's where to hit it") >= 0 || mawNarr.indexOf("A bright point of light pulses in the middle of its chest.") < 0) {
  console.error("maw narration", mawNarr);
  process.exit(1);
}
const mawChoices = (mawAsk.choices || []).map((c) => c.text + ":" + (c.event || ""));
if (mawChoices.join(",") !== "Yes:boss_start,Not yet:" || mawAsk.onEnd) {
  console.error("maw choices", mawChoices, mawAsk.onEnd);
  process.exit(1);
}
const cantorChoices = SF.dialogueNodes["cinderveil.cantor.confront"].choices.map((c) => c.setFlags.cantor_choice);
if (cantorChoices.join(",") !== "spare,listen,refuse") {
  console.error("cantor choices", cantorChoices);
  process.exit(1);
}
const script = fs.readFileSync("docs/script/act1.md", "utf8");
function norm(text) {
  return String(text || "").replace(/\*/g, "").toLowerCase();
}
const scriptNorm = norm(script);
for (const node of Object.values(SF.dialogueNodes)) {
  for (const line of node.lines) {
    const text = SF.lineText ? SF.lineText(line) : (typeof line === "string" ? line : line.text);
    if (text === "(Script pending)") continue;
    const shown = norm(text);
    if (shown.includes("the camera")) {
      console.error("stage direction on screen", node.id, text);
      process.exit(1);
    }
    const parts = shown.split(/(?<=[.!?])\s+/).filter(Boolean);
    const covered = scriptNorm.includes(shown) || (parts.length > 1 && parts.every((part) => scriptNorm.includes(part)));
    if (!covered) {
      console.error("script missing line from", node.id, text);
      process.exit(1);
    }
  }
  for (const choice of node.choices || []) {
    if (!scriptNorm.includes(norm(choice.text))) {
      console.error("script missing choice from", node.id, choice.text);
      process.exit(1);
    }
  }
}
if (!SF.dialogueNodes["bark.ilsa.no_grapple"]) {
  console.error("missing bark.ilsa.no_grapple");
  process.exit(1);
}
["spare", "listen", "refuse"].forEach((choice) => {
  const epi = SF.dialogueNodes["cinderveil.kestrel.epilogue_" + choice];
  const finale = SF.dialogueNodes["cinderveil.act1.finale"];
  if (!epi || epi.next !== "cinderveil.act1.finale" || epi.onEnd !== "epilogue_done") {
    console.error("epilogue is not wired", choice, epi && epi.next, epi && epi.onEnd);
    process.exit(1);
  }
  if (!finale || !norm(SF.lineText(finale.lines[0])).includes("highspire")) {
    console.error("finale does not name Highspire");
    process.exit(1);
  }
});

const unknown = freshPlay();
SF.startDialogue("no.such.line");
if (unknown.mode !== "dialogue" || unknown.dialogue.lines.length !== 1) {
  console.error("unknown id did not placeholder");
  process.exit(1);
}
unknown.dialogue.lock = 0;
SF.advanceDialogue();
if (unknown.mode !== "play") {
  console.error("placeholder did not close");
  process.exit(1);
}
SF.startDialogue(null);
if (!SF.state.dialogue) {
  console.error("null id crashed");
  process.exit(1);
}

const ending = freshPlay();
SF.startDialogue("cinderveil.cantor.confront");
guard = 0;
while (ending.mode === "dialogue" && guard < 40) {
  ending.dialogue.lock = 0;
  if (ending.dialogue.phase === "choice") {
    const listen = ending.dialogue.choices.findIndex((c) => c.setFlags && c.setFlags.cantor_choice === "listen");
    SF.chooseDialogue(listen);
  } else SF.advanceDialogue();
  guard += 1;
}
if (ending.flags.cantor_choice !== "listen" || ending.mode !== "play" || !ending.flags.epilogueHeard || ending.quest !== "act1") {
  console.error("cantor choice did not land", ending.flags.cantor_choice, ending.mode, ending.quest, ending.flags.epilogueHeard);
  process.exit(1);
}
SF.saveGame({ silent: true });
const kept = SF.readSave();
if (!kept || kept.flags.cantor_choice !== "listen") {
  console.error("cantor choice did not save");
  process.exit(1);
}

function heardLines(state) {
  const heard = [];
  let steps = 0;
  while (state.mode === "dialogue" && state.dialogue && state.dialogue.phase !== "choice" && steps < 24) {
    heard.push(state.dialogue.full);
    state.dialogue.lock = 0;
    SF.advanceDialogue();
    steps += 1;
  }
  return heard.join("\n");
}
const thanks = freshPlay();
thanks.flags.asked_maren = "hush";
SF.startDialogue("emberhold.maren.lamp_lit");
const hushText = heardLines(thanks);
if (!hushText.includes("pulling back from the cliffs") || hushText.includes("I still can't tell you")) {
  console.error("lamp thanks ignored the hush flag", hushText);
  process.exit(1);
}
if (thanks.mode !== "play" || (thanks.dialogue && thanks.dialogue.choices && thanks.dialogue.choices.length)) {
  console.error("lamp thanks should close without a reply");
  process.exit(1);
}
const handThanks = freshPlay();
handThanks.flags.asked_maren = "hand";
SF.startDialogue("emberhold.maren.lamp_lit");
const handText = heardLines(handThanks);
if (!handText.includes("I still can't tell you") || handText.includes("pulling back from the cliffs")) {
  console.error("lamp thanks ignored the hand flag", handText);
  process.exit(1);
}

function drainScene(state, picks) {
  const lines = [];
  let guard = 0;
  const queue = picks.slice();
  while (state.mode === "dialogue" && state.dialogue && guard < 80) {
    const d = state.dialogue;
    d.lock = 0;
    if (d.phase === "choice") {
      SF.chooseDialogue(queue.length ? queue.shift() : 0);
    } else {
      if (d.full) lines.push((d.speaker || "") + ": " + d.full);
      SF.advanceDialogue();
    }
    guard += 1;
  }
  return lines.join("\n");
}

const meatNodes = [
  "emberhold.dell.intro", "emberhold.dell.shards", "emberhold.dell.leave", "emberhold.dell.after",
  "emberhold.maren.evening", "emberhold.maren.fallen", "emberhold.maren.order", "emberhold.maren.evening_end",
  "cinderveil.sail.trust", "cinderveil.sail.trust_why", "cinderveil.sail.trust_man",
  "cinderveil.quay.street", "cinderveil.quay.help", "cinderveil.quay.what",
  "cinderveil.hesk.why", "cinderveil.hesk.safe", "cinderveil.hesk.more", "cinderveil.hesk.after",
  "cinderveil.ilsa.doubt", "cinderveil.ilsa.doubt_choir", "cinderveil.ilsa.doubt_lamp",
  "cinderveil.cantor.quay", "cinderveil.cantor.quay_ask", "cinderveil.cantor.quay_warn",
  "emberhold.pell.larder", "emberhold.hale.smithy", "emberhold.sefa.bench",
  "cinderveil.ada.bark", "cinderveil.corin.bark", "cinderveil.tobin.bark",
  "cinderveil.marta.goods", "cinderveil.jem.cup", "cinderveil.nell.fish"
];
meatNodes.forEach((id) => {
  if (!SF.dialogueNodes[id] || !SF.dialogueNodes[id].lines || !SF.dialogueNodes[id].lines.length) {
    fail("missing scene " + id);
  }
});
if (SF.dialogueNodes["cinderveil.sail.lane"].next !== "cinderveil.sail.trust") fail("the crossing skipped Kestrel's trust");

const e1 = freshPlay();
e1.flags.metMaren = true;
SF.mountIsland("emberhold");
const bram = SF.npcById("bram");
if (!bram || !SF.walkable(bram.x, bram.y)) fail("Bram is not on Lampfoot");
e1.player.x = bram.x;
e1.player.y = bram.y;
SF.tryInteract();
const e1Text = drainScene(e1, [0, 0]);
if (!e1Text.includes("You're the one off the stones. Maren said you'd be by.")) fail("E1 opening changed");
if (!e1Text.includes("I board up the back windows when the lamp gets low.")) fail("E1 Bram line changed");
if (!e1Text.includes("He does it every night now.")) fail("E1 Wren line changed");
if (!e1Text.includes("My family's been on this hill for five generations.")) fail("E1 leave branch changed");
if (!e1.flags.met_bram) fail("E1 did not set met_bram");
if (e1.mode !== "play") fail("E1 did not return to play");

const c1 = freshPlay();
c1.flags.metCinderKestrel = true;
SF.mountIsland("cinderveil");
c1.island = "cinderveil";
const bell = SF.circle("bell");
if (!bell) fail("Bell Square is missing");
c1.player.x = bell.x + bell.w / 2;
c1.player.y = bell.y + bell.h / 2;
if (!SF.walkable(c1.player.x, c1.player.y)) fail("Bell Square center is not walkable");
const quayToAsh = Math.hypot(c1.player.x - 46 * 16, c1.player.y - 52 * 16) / 16;
if (quayToAsh > 60) fail("Quay to Ashfields is " + quayToAsh.toFixed(1) + " tiles");
SF.onTownZone(c1, { id: "bell" });
const c1Text = drainScene(c1, [1]);
if (!c1Text.includes("Corin, get the other side. Push.")) fail("C1 Ada line changed");
if (!c1Text.includes("I rang it eleven times last night.")) fail("C1 Tobin line changed");
if (!c1Text.includes("find Tamsin Reed")) fail("C1 did not point at Tamsin");
if (!c1.flags.quay_street_seen) fail("C1 did not set quay_street_seen");
SF.onTownZone(c1, { id: "bell" });
if (c1.mode === "dialogue") fail("C1 played twice");

const h1 = freshPlay();
SF.startDialogue("cinderveil.tamsin.grapple_gift");
const h1Lines = [];
let h1Guard = 0;
while (h1.mode === "dialogue" && h1.dialogue && h1Guard < 20) {
  h1.dialogue.lock = 0;
  if (h1.dialogue.full) h1Lines.push(h1.dialogue.full);
  SF.advanceDialogue();
  h1Guard += 1;
}
const h1Text = h1Lines.join("\n");
const gaugeAt = h1Text.indexOf("Huh. That's not right. A normal shard moves this to about here.");
const doneAt = h1Text.indexOf("Done! Aim at a hook point");
if (gaugeAt < 0 || doneAt < 0 || gaugeAt > doneAt) fail("H1 is not inside the grapple gift");
if (!h1Text.includes("Yours went all the way and stayed there.")) fail("H1 second line changed");
if (!h1.player.grapple && !h1.flags.grapple) {
  /* grant_grapple runs on end */
}
if (!h1.flags.grapple && !(h1.player && h1.player.grapple)) fail("H1 did not still grant the grapple");

function toChoice(state) {
  let guard = 0;
  while (state.mode === "dialogue" && state.dialogue && state.dialogue.phase !== "choice" && guard < 40) {
    state.dialogue.lock = 0;
    SF.advanceDialogue();
    guard += 1;
  }
}

const x1 = freshPlay();
SF.startDialogue("cinderveil.sail.trust");
const x1Text = drainScene(x1, [0]);
if (!x1Text.includes("I don't take passengers. Cargo, yes. People, almost never.")) fail("test X1 trust why: opening changed");
if (!x1Text.includes("You lit Maren's lamp and didn't ask for a thing.")) fail("test X1 trust why: reason changed");
if (!x1Text.includes("Right. Back to work. Cinderveil's close.")) fail("test X1 trust why: close changed");
if (!x1.flags.kestrel_trust) fail("test X1 trust why: kestrel_trust was not set");

const x1Man = freshPlay();
SF.startDialogue("cinderveil.sail.trust");
const x1ManText = drainScene(x1Man, [1]);
if (!x1ManText.includes("I'm still here and he's not. I don't talk about the rest.")) fail("test X1 trust man: answer changed");
if (!x1Man.flags.kestrel_trust) fail("test X1 trust man: kestrel_trust was not set");

const e2Locked = freshPlay();
e2Locked.flags.lampLit = true;
e2Locked.flags.marenLampTalk = true;
SF.mountIsland("emberhold");
if (SF.emberholdNode("maren", e2Locked) !== "emberhold.maren.evening") fail("test E2 evening branches: Maren did not route to the evening");
SF.state = e2Locked;
e2Locked.mode = "play";
SF.startDialogue("emberhold.maren.evening");
toChoice(e2Locked);
const lockedChoices = (e2Locked.dialogue.choices || []).map((c) => c.text);
if (lockedChoices.indexOf("How many islands have fallen?") >= 0) fail("test E2 evening branches: fallen islands was offered before the Cantor");
if (lockedChoices.indexOf("Tell me about the Lanternwrights.") < 0) fail("test E2 evening branches: the order question was missing");

const e2 = freshPlay();
e2.flags.lampLit = true;
e2.flags.marenLampTalk = true;
e2.flags.met_cantor = true;
e2.player.hp = 5;
SF.mountIsland("emberhold");
SF.state = e2;
e2.mode = "play";
context.localStorage.removeItem(SF.SAVE_KEY);
SF.startDialogue("emberhold.maren.evening");
const e2Text = drainScene(e2, [0, 0, 0]);
if (!e2Text.includes("Seven. Seven islands in my lifetime.")) fail("test E2 evening branches: fallen answer changed");
if (!e2Text.includes("There used to be hundreds of us.")) fail("test E2 evening branches: order answer changed");
if (!e2Text.includes("bring Kestrel back in one piece.")) fail("test E2 evening branches: ending changed");
if (!e2.flags.maren_evening) fail("test E2 evening branches: maren_evening was not set");
if (!e2.flags.asked_fallen) fail("test E2 evening branches: asked_fallen was not set");
if (e2.player.hp !== e2.player.maxHp) fail("test E2 heal and save: Maren did not heal");
const e2Save = SF.readSave();
if (!e2Save || !e2Save.flags || !e2Save.flags.maren_evening) fail("test E2 heal and save: the evening was not saved");
if (!e2Save.player || e2Save.player.hp !== e2Save.player.maxHp) fail("test E2 heal and save: the heal was not saved");

function playHesk(flags, picks) {
  const state = freshPlay();
  Object.keys(flags).forEach((key) => { state.flags[key] = flags[key]; });
  SF.mountIsland("cinderveil");
  state.island = "cinderveil";
  SF.state = state;
  state.mode = "play";
  const id = SF.cinderNode("hesk", state);
  if (!id) fail("test C2: Hesk had no route");
  SF.startDialogue(id);
  return { state: state, id: id, text: drainScene(state, picks) };
}

const c2Steady = playHesk({}, [0, 0]);
if (c2Steady.id !== "cinderveil.hesk.rumor") fail("test C2 steady: first talk was not the rumor");
if (!c2Steady.text.includes("It's a Cinder Maw")) fail("test C2 steady: canon line changed");
if (!c2Steady.text.includes("I joined three years ago.")) fail("test C2 steady: new lines missing");
if (!c2Steady.text.includes("Because I helped bring it here.")) fail("test C2 steady: why branch changed");
if (c2Steady.state.flags.hesk_mood !== "steady") fail("test C2 steady: mood was " + c2Steady.state.flags.hesk_mood);
if (!c2Steady.state.flags.metHesk) fail("test C2 steady: Hesk was not remembered");
if (SF.cinderNode("hesk", c2Steady.state) !== "bark.hesk.crate") fail("test C2 steady: revisit did not return to the crate bark");

const c2Pressed = playHesk({}, [1]);
if (c2Pressed.state.flags.hesk_mood !== "pressed") fail("test C2 pressed revisit: mood was " + c2Pressed.state.flags.hesk_mood);
if (!c2Pressed.state.flags.hesk_more) fail("test C2 pressed revisit: hesk_more was not set");
if (!c2Pressed.text.includes("when you're not in a hurry.")) fail("test C2 pressed revisit: the hurry line changed");
if (SF.cinderNode("hesk", c2Pressed.state) !== "cinderveil.hesk.more") fail("test C2 pressed revisit: the rest was not offered");
SF.state = c2Pressed.state;
SF.startDialogue("cinderveil.hesk.more");
const c2More = drainScene(c2Pressed.state, [1]);
if (!c2More.includes("I left that night.")) fail("test C2 pressed revisit: the steady extras were missing");
if (!c2More.includes("Are you safe here?") && !c2More.includes("They'll find me eventually.")) fail("test C2 pressed revisit: the safe branch was missing");
if (!c2Pressed.state.flags.hesk_more_heard) fail("test C2 pressed revisit: hesk_more_heard was not set");
if (SF.cinderNode("hesk", c2Pressed.state) !== "bark.hesk.crate") fail("test C2 pressed revisit: a third talk replayed the extras");

const c2After = playHesk({ metHesk: true, hesk_mood: "steady", vaultOpen: true }, []);
if (c2After.id !== "cinderveil.hesk.after") fail("test C2 after vault: route was " + c2After.id);
if (!c2After.text.includes("You're going in. Please be careful.")) fail("test C2 after vault: warning changed");
if (!c2After.state.flags.hesk_after) fail("test C2 after vault: hesk_after was not set");
if (SF.cinderNode("hesk", c2After.state) !== "bark.hesk.crate") fail("test C2 after vault: Hesk did not return to the crate");

const c4 = freshPlay();
SF.mountIsland("cinderveil");
c4.island = "cinderveil";
c4.flags.grapple = true;
SF.state = c4;
c4.mode = "play";
SF.startDialogue("cinderveil.cantor.quay");
const c4Text = drainScene(c4, [0]);
if (!c4Text.includes("Hello. I'm the Cantor, of the Hollow Choir. Please don't run off.")) fail("test C4 cantor quay: first greeting changed");
if (c4Text.includes("Hello again. You found Tamsin.")) fail("test C4 cantor quay: greeted again before you had met");
if (!c4Text.includes("I'll answer that honestly when you come out.")) fail("test C4 cantor quay: ask branch changed");
if (!c4.flags.met_cantor || !c4.flags.cantor_quay) fail("test C4 cantor quay: met_cantor was not set");
SF.startDialogue("cinderveil.cantor.confront");
const c4Again = drainScene(c4, [0]);
if (!c4Again.includes("Hello again, Wayfarer. You lit Maren's lamp, and now this one.")) fail("test C4 hello again: confront did not greet again");

function countSafeTown(island, names) {
  SF.mountIsland(island);
  const bounds = SF.bounds;
  let total = 0;
  const step = 16;
  let y, x, zone;
  for (y = 8; y < bounds.h; y += step) {
    for (x = 8; x < bounds.w; x += step) {
      if (!SF.walkable(x, y)) continue;
      zone = SF.zoneAt(x, y);
      if (names[zone.name]) total += 1;
    }
  }
  return total;
}

const lampfootTiles = countSafeTown("emberhold", {
  Lampfoot: 1, "Dell Row": 1, "The Green": 1, "Pell's Larder": 1,
  "Hale's Smithy": 1, "Old Shrine": 1, "Maren's Cottage": 1, "Vane's Perch": 1
});
if (lampfootTiles < 4000) fail("test lampfoot size: safe tiles " + lampfootTiles);
const lowmoorTiles = countSafeTown("cinderveil", {
  "Upper Town": 1, "Lower Quay": 1, "Bell Square": 1, "Long Stair": 1,
  "Lowmoor Quay": 1, "The Pier": 1
});
if (lowmoorTiles < 4700) fail("test lowmoor size: safe tiles " + lowmoorTiles);

SF.mountIsland("emberhold");
const townFlags = { metMaren: true, lampLit: true, cinderLit: true };
Object.keys(SF.ZONES).forEach((id) => {
  if (!/^(green-|lampfoot|dell-lane|larder|smithy|shrine|bell|upper-|lower-|long-stair)/.test(id)) return;
  if (SF.encounterRateFor(id, townFlags) !== 0) fail("test town regions safe: " + id + " rolls fights");
});
const safeSpots = [[84 * 16 + 8, 40 * 16 + 8, "emberhold"], [bram.x, bram.y, "emberhold"]];
SF.mountIsland("cinderveil");
const bellZone = SF.circle("bell");
safeSpots.push([bellZone.x + bellZone.w / 2, bellZone.y + bellZone.h / 2, "cinderveil"]);
safeSpots.push([52 * 16 + 8, 96 * 16 + 8, "cinderveil"]);
safeSpots.forEach((spot) => {
  SF.mountIsland(spot[2]);
  const probe = freshPlay();
  probe.mode = "play";
  probe.flags.metMaren = true;
  probe.flags.lampLit = spot[2] === "emberhold";
  probe.encounterGrace = 0;
  SF.state = probe;
  const zone = SF.zoneAt(spot[0], spot[1]);
  if (SF.encounterRateFor(zone.id, probe.flags) !== 0) fail("test town regions safe: " + zone.id + " at " + spot[0] + "," + spot[1]);
  if (SF.rollEncounter(probe, zone, function () { return 0; })) fail("test town regions safe: a fight started in " + zone.name);
});

SF.mountIsland("cinderveil");
if (SF.walkable(120 * 16 + 8, 88 * 16 + 8)) fail("test town walls block: the east wing wall is open");
if (SF.walkable(16 * 16 + 8, 88 * 16 + 8)) fail("test town walls block: the west wing wall is open");
for (let stepY = 78; stepY <= 108; stepY += 2) {
  if (!SF.walkable(52 * 16 + 8, stepY * 16 + 8)) fail("test long stair connects: blocked at y " + stepY);
}
const stairFoot = SF.zoneAt(52 * 16 + 8, 104 * 16 + 8);
const stairHead = SF.zoneAt(52 * 16 + 8, 80 * 16 + 8);
if (stairFoot.name !== "Long Stair" && stairFoot.name !== "Lower Quay" && stairFoot.name !== "The Pier") {
  fail("test long stair connects: the foot is " + stairFoot.name);
}
if (stairHead.name !== "Long Stair" && stairHead.name !== "Upper Town" && stairHead.name !== "Bell Square") {
  fail("test long stair connects: the head is " + stairHead.name);
}

const quietTalk = freshPlay();
quietTalk.mode = "play";
quietTalk.flags.metMaren = false;
quietTalk.hints.moved = true;
quietTalk.hints.dash = true;
quietTalk.playTime = 50;
SF.mountIsland("emberhold");
SF.state = quietTalk;
quietTalk.player.x = bram.x;
quietTalk.player.y = bram.y;
const quietNear = SF.nearestInteract();
if (quietNear && quietNear.kind === "npc" && (quietNear.ref.id === "bram" || quietNear.ref.id === "wren")) {
  fail("test talk hidden: " + quietNear.ref.id + " offers Talk before Maren");
}
if (!SF.npcOffersTalk(bram, quietTalk) && !SF.npcOffersTalk(SF.npcById("wren"), quietTalk)) {
  const quietCoach = SF.coachLine(quietTalk) || "";
  if (quietCoach.indexOf("Talk") >= 0) fail("test talk hidden: coach says Talk before Maren");
}
SF.tryInteract();
if (quietTalk.mode !== "play") fail("test talk hidden: Talk entered a scene before Maren");
quietTalk.flags.metMaren = true;
if (!SF.npcOffersTalk(bram, quietTalk)) fail("test talk hidden: Bram stays silent after Maren");
SF.tryInteract();
if (quietTalk.mode !== "dialogue" || !quietTalk.dialogue || quietTalk.dialogue.id !== "emberhold.dell.intro") {
  fail("test talk hidden: Bram did not open after Maren");
}
quietTalk.mode = "play";
quietTalk.dialogue = null;

function walkReach(island, origin, targets) {
  SF.mountIsland(island);
  const step = 16;
  function segmentOpen(x0, y0, x1, y1) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    let i, t;
    for (i = 0; i <= n; i++) {
      t = i / n;
      if (!SF.walkable(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return false;
    }
    return true;
  }
  const seen = new Set();
  const queue = [];
  const x0 = Math.round(origin.x / step) * step;
  const y0 = Math.round(origin.y / step) * step;
  function key(x, y) { return x + "," + y; }
  if (!SF.walkable(x0, y0)) return targets.map((t) => t.name);
  seen.add(key(x0, y0));
  queue.push([x0, y0]);
  let qi, x, y, dir, nx, ny, dirs;
  dirs = [[step, 0], [-step, 0], [0, step], [0, -step]];
  for (qi = 0; qi < queue.length; qi++) {
    x = queue[qi][0];
    y = queue[qi][1];
    for (dir = 0; dir < dirs.length; dir++) {
      nx = x + dirs[dir][0];
      ny = y + dirs[dir][1];
      if (seen.has(key(nx, ny))) continue;
      if (!segmentOpen(x, y, nx, ny)) continue;
      seen.add(key(nx, ny));
      queue.push([nx, ny]);
    }
  }
  return targets.filter((t) => {
    const sx = Math.round(t.x / step) * step;
    const sy = Math.round(t.y / step) * step;
    let dx, dy;
    for (dy = -step; dy <= step; dy += step) {
      for (dx = -step; dx <= step; dx += step) {
        if (seen.has(key(sx + dx, sy + dy))) return false;
      }
    }
    return true;
  }).map((t) => t.name);
}

// Emberhold's walk-reach runs after the tile map is adopted. The shape
// world is not the collision the player hits.
SF.mountIsland("cinderveil");
const missedCinder = walkReach("cinderveil", SF.DOCKS.cinderveil, [
  { name: "Nell", x: SF.npcById("nell").x, y: SF.npcById("nell").y }
]);
if (missedCinder.length) fail("test walk reach: " + missedCinder.join(", ") + " unreachable on foot from the Cinderveil dock");

const sail = freshPlay();
sail.flags.lampLit = true;
sail.quest = "stirring";
sail.player.x = SF.NPCS[1].x;
sail.player.y = SF.NPCS[1].y;
SF.tryInteract();
guard = 0;
while (sail.mode === "dialogue" && guard < 24) {
  sail.dialogue.lock = 0;
  if (sail.dialogue.phase === "choice") SF.chooseDialogue(0);
  else SF.advanceDialogue();
  guard += 1;
}
if (sail.quest !== "hooked" || !sail.flags.kestrelAfter || sail.flags.sail_answer !== "yes") {
  console.error("sail offer did not hook the quest", sail.quest, sail.flags);
  process.exit(1);
}

const askSail = freshPlay();
askSail.flags.lampLit = true;
askSail.flags.met_cantor = true;
SF.startDialogue("emberhold.kestrel.offer_sail");
guard = 0;
let askedWaiting = false;
let sailBack = false;
while (askSail.mode === "dialogue" && guard < 24) {
  askSail.dialogue.lock = 0;
  if (askSail.dialogue.phase === "choice") {
    const waiting = askSail.dialogue.choices.findIndex((c) => c.next === "emberhold.kestrel.sail_what");
    const letsGo = askSail.dialogue.choices.findIndex((c) => c.next === "emberhold.kestrel.sail_yes");
    if (!askedWaiting && waiting >= 0) {
      askedWaiting = true;
      if (letsGo < 0) {
        console.error("Let's go was missing beside What's waiting");
        process.exit(1);
      }
      SF.chooseDialogue(waiting);
    } else if (askedWaiting && letsGo >= 0 && waiting < 0) {
      sailBack = true;
      SF.chooseDialogue(letsGo);
    } else {
      console.error("Kestrel's offer did not keep Let's go", askSail.dialogue.choices.map((c) => c.text));
      process.exit(1);
    }
  } else SF.advanceDialogue();
  guard += 1;
}
if (!sailBack || askSail.flags.sail_answer !== "yes" || !askSail.flags.sail_asked) {
  console.error("What's waiting skipped Let's go", askSail.flags);
  process.exit(1);
}
const firstMeet = askSail.dialogueNodes ? null : SF.dialogueNodes["emberhold.kestrel.offer_sail"].lines[0];
if (!firstMeet || !String(firstMeet.text || firstMeet).includes("Kestrel Vane")) {
  console.error("offer_sail lost Kestrel's introduction");
  process.exit(1);
}

if (typeof context.startDialogue !== "function") {
  console.error("startDialogue is not global");
  process.exit(1);
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function checkVaultGate() {
  const savedState = SF.state;
  const savedIsland = SF.islandId;
  const probe = SF.fresh();
  probe.mode = "play";
  probe.player.shardstep = true;
  probe.flags.shardstep = true;
  probe.encounterGrace = 80;
  SF.state = probe;
  const reach = SF.DASH_REACH_PLUS;
  const hook = SF.circle("hookledge");
  if (hook) {
    let overshoot = null;
    for (let ring = 48; ring <= 180 && !overshoot; ring += 16) {
      for (let a = 0; a < 36 && !overshoot; a++) {
        const ang = a * Math.PI / 18;
        const x = hook.x + Math.cos(ang) * (hook.rx + ring);
        const y = hook.y + Math.sin(ang) * (hook.ry + ring);
        if (!SF.walkable(x, y)) continue;
        const aim = Math.atan2(hook.y - y, hook.x - x);
        const ex = x + Math.cos(aim) * reach;
        const ey = y + Math.sin(aim) * reach;
        if (SF.walkable(ex, ey)) continue;
        let crossed = false;
        for (let t = 0.2; t <= 0.9; t += 0.1) {
          const px = x + (ex - x) * t;
          const py = y + (ey - y) * t;
          const dx = (px - hook.x) / hook.rx;
          const dy = (py - hook.y) / hook.ry;
          if (dx * dx + dy * dy <= 1 && SF.groundWalkable(px, py)) crossed = true;
        }
        if (crossed) overshoot = { x, y, fx: Math.cos(aim), fy: Math.sin(aim) };
      }
    }
    if (overshoot) {
      probe.player.x = overshoot.x;
      probe.player.y = overshoot.y;
      probe.player.fx = overshoot.fx;
      probe.player.fy = overshoot.fy;
      probe.player.safeX = overshoot.x;
      probe.player.safeY = overshoot.y;
      probe.player.dashCd = 0;
      probe.player.dashT = 0;
      probe.player.hp = probe.player.maxHp;
      const hp = probe.player.hp;
      if (!SF.startDash(probe.player)) fail("hook overshoot dash did not start");
      let steps = 0;
      while (probe.player.dashT > 0 && steps < 40) {
        SF.updatePlayer(0.016);
        steps += 1;
      }
      if (!SF.walkable(probe.player.x, probe.player.y)) fail("hook overshoot left the hero in the sky");
      if (probe.player.hp < hp) fail("hook overshoot cost health");
      const landed = Math.hypot(probe.player.x - hook.x, probe.player.y - hook.y);
      const started = Math.hypot(overshoot.x - hook.x, overshoot.y - hook.y);
      if (landed >= started) fail("hook overshoot stopped on the near shore");
    }
  }

  SF.mountIsland("cinderveil");
  SF.state = probe;
  probe.island = "cinderveil";
  probe.flags.vaultOpen = false;
  probe.enemies = [];
  const shapes = (SF.WALK.circles || []).concat(SF.WALK.rects || []);
  const gated = shapes.filter((sh) => sh.seal === "vaultOpen");
  if (gated.length < 4) fail("vault seal shapes missing");
  const maw = SF.circle("maw");
  if (!maw || maw.seal) fail("the maw chamber was sealed");
  const vledge = SF.circle("vledge");
  const vault = SF.circle("vault");
  const ledgeX = vledge.x + vledge.w / 2;
  const ledgeY = vledge.y + vledge.h / 2;
  const vaultX = vault.x + vault.w / 2;
  const vaultY = vault.y + vault.h / 2;
  if (SF.walkable(ledgeX, ledgeY) || SF.walkable(vaultX, vaultY)) fail("vault ground is walkable before it opens");
  if (!SF.groundWalkable(ledgeX, ledgeY) || !SF.groundWalkable(vaultX, vaultY)) {
    fail("vault gate hid the drawn ground");
  }
  if (SF.zoneAt(ledgeX, ledgeY).id !== "hush" || SF.zoneAt(vaultX, vaultY).id !== "hush") {
    fail("vault zone stayed open before the trial");
  }
  gated.forEach((sh) => {
    const x = sh.w != null && sh.rx == null ? sh.x + sh.w / 2 : sh.x;
    const y = sh.h != null && sh.ry == null ? sh.y + sh.h / 2 : sh.y;
    if (SF.walkable(x, y)) fail("sealed shape is walkable " + sh.id);
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  gated.forEach((sh) => {
    const x0 = sh.w != null && sh.rx == null ? sh.x : sh.x - (sh.rx || sh.r);
    const y0 = sh.h != null && sh.ry == null ? sh.y : sh.y - (sh.ry || sh.r);
    const x1 = sh.w != null && sh.rx == null ? sh.x + sh.w : sh.x + (sh.rx || sh.r);
    const y1 = sh.h != null && sh.ry == null ? sh.y + sh.h : sh.y + (sh.ry || sh.r);
    minX = Math.min(minX, x0);
    minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1);
    maxY = Math.max(maxY, y1);
  });
  const pad = reach + 16;
  for (let y = minY - pad; y <= maxY + pad; y += 16) {
    for (let x = minX - pad; x <= maxX + pad; x += 16) {
      if (!SF.walkable(x, y)) continue;
      if (SF.vaultSealedAt(x, y)) fail("walkable point is inside the sealed vault");
      for (let a = 0; a < 24; a++) {
        const ang = a * Math.PI / 12;
        const ex = x + Math.cos(ang) * reach;
        const ey = y + Math.sin(ang) * reach;
        for (let t = 0.25; t <= 1; t += 0.25) {
          const px = x + (ex - x) * t;
          const py = y + (ey - y) * t;
          if (SF.vaultSealedAt(px, py) && SF.walkable(px, py)) {
            fail("shardstep reaches the vault from " + x + "," + y);
          }
        }
      }
    }
  }
  let shoreY = ledgeY;
  while (shoreY < 90 * 16 && !SF.walkable(ledgeX, shoreY)) shoreY += 1;
  if (!SF.walkable(ledgeX, shoreY)) fail("no mainland south of the vault ledge");
  probe.player.x = ledgeX;
  probe.player.y = shoreY;
  probe.player.fx = 0;
  probe.player.fy = -1;
  probe.player.safeX = ledgeX;
  probe.player.safeY = shoreY;
  probe.player.dashCd = 0;
  probe.player.dashT = 0;
  probe.player.hp = probe.player.maxHp;
  probe.player.grappleT = 0;
  const beforeHp = probe.player.hp;
  if (!SF.startDash(probe.player)) fail("vault shardstep did not start");
  let hopped = 0;
  while (probe.player.dashT > 0 && hopped < 40) {
    SF.updatePlayer(0.016);
    hopped += 1;
  }
  if (SF.vaultSealedAt(probe.player.x, probe.player.y)) fail("shardstep landed in the vault");
  if (!SF.walkable(probe.player.x, probe.player.y)) fail("shardstep into the vault fell");
  if (probe.player.hp < beforeHp) fail("shardstep into the vault took damage");

  function loadParked(version, x, y, flags, quest) {
    const s = SF.fresh();
    s.mode = "play";
    const data = {
      v: version,
      quest: quest,
      island: "cinderveil",
      flags: Object.assign({ vaultOpen: false, metTamsin: true, grapple: true, shardstep: true }, flags || {}),
      player: {
        x: x, y: y, fx: 1, fy: 0, hp: 40, maxHp: 40, xp: 0, level: 1, atk: 12,
        shardstep: true, grapple: true
      },
      enemies: [],
      checkpoint: { x: x, y: y, island: "cinderveil", kind: "post" },
      checkpoints: { cinderveil: { x: x, y: y, island: "cinderveil", kind: "post" } }
    };
    SF.state = s;
    if (!SF.applySave(s, data)) fail("vault save did not load");
    return s;
  }
  const dock = SF.DOCKS.cinderveil;
  [[1, "vault"], [3, "trial"], [4, "quay"]].forEach((row) => {
    const parked = loadParked(row[0], row[0] < 4 ? ledgeX : vaultX, row[0] < 4 ? ledgeY : vaultY, { vaultOpen: false }, row[1]);
    SF.state = parked;
    if (Math.hypot(parked.player.x - dock.x, parked.player.y - dock.y) > 1) {
      fail("v" + row[0] + " save stayed in the vault at " + parked.player.x + "," + parked.player.y);
    }
    if (!SF.walkable(parked.player.x, parked.player.y) || SF.vaultSealedAt(parked.player.x, parked.player.y)) {
      fail("v" + row[0] + " save did not reach legal ground");
    }
    if (SF.vaultSealedAt(parked.checkpoint.x, parked.checkpoint.y, "cinderveil")) {
      fail("v" + row[0] + " checkpoint stayed in the vault");
    }
  });
  const opened = loadParked(4, vaultX, vaultY, { vaultOpen: true }, "seal");
  SF.state = opened;
  if (Math.hypot(opened.player.x - vaultX, opened.player.y - vaultY) > 1) fail("open vault save was moved");
  if (!SF.walkable(vaultX, vaultY) || !SF.walkable(ledgeX, ledgeY)) fail("vault stayed shut after vaultOpen");
  if (SF.zoneAt(vaultX, vaultY).id !== "vault") fail("vault zone stayed shut after vaultOpen");
  const cliff = SF.HOOKS.find((h) => h.id === "hook1-cliff");
  const lip = SF.HOOKS.find((h) => h.id === "hook1-ledge");
  const up = SF.HOOKS.find((h) => h.id === "hook2-ledge");
  const door = SF.HOOKS.find((h) => h.id === "hook2-vault");
  if (!SF.hookLive(cliff) || !SF.hookLive(lip) || !SF.hookLive(up) || !SF.hookLive(door)) {
    fail("grapple route stayed shut after the trial");
  }
  opened.mode = "play";
  opened.player.x = cliff.x;
  opened.player.y = cliff.y;
  opened.player.fx = 0;
  opened.player.fy = -1;
  opened.player.grapple = true;
  opened.player.grappleCd = 0;
  opened.player.grappleT = 0;
  opened.player.safeX = cliff.x;
  opened.player.safeY = cliff.y;
  opened.player.hp = opened.player.maxHp;
  opened.enemies = [];
  opened.ghosts = [];
  if (!SF.fireGrapple(opened.player, { x: 0, y: -1 })) fail("grapple route did not fire after the trial");
  let pulls = 0;
  while (opened.player.grappleT > 0 && pulls < 40) {
    SF.update(0.02);
    pulls += 1;
  }
  if (!SF.walkable(opened.player.x, opened.player.y) || SF.dist(opened.player.x, opened.player.y, lip.x, lip.y) > 36) {
    fail("grapple route missed the vault ledge " + opened.player.x + "," + opened.player.y);
  }
  opened.player.x = up.x;
  opened.player.y = up.y;
  opened.player.fx = 0;
  opened.player.fy = -1;
  opened.player.grappleCd = 0;
  opened.player.grappleT = 0;
  opened.player.safeX = up.x;
  opened.player.safeY = up.y;
  if (!SF.fireGrapple(opened.player, { x: 0, y: -1 })) fail("second grapple did not fire after the trial");
  pulls = 0;
  while (opened.player.grappleT > 0 && pulls < 40) {
    SF.update(0.02);
    pulls += 1;
  }
  if (!SF.walkable(opened.player.x, opened.player.y) || SF.dist(opened.player.x, opened.player.y, door.x, door.y) > 36) {
    fail("grapple route missed the vault " + opened.player.x + "," + opened.player.y);
  }

  SF.mountIsland(savedIsland || "emberhold");
  SF.state = savedState;
}

function checkRescueFallback() {
  const savedState = SF.state;
  const savedIsland = SF.islandId;
  const probe = SF.fresh();
  probe.mode = "play";
  probe.enemies = [];
  probe.flags.vaultOpen = false;
  SF.mountIsland("cinderveil");
  SF.state = probe;
  probe.island = "cinderveil";
  const ledge = SF.circle("vledge");
  const lx = ledge.x + ledge.w / 2;
  const ly = ledge.y + ledge.h / 2;
  const ash = SF.circle("ash");
  const dock = SF.DOCKS.cinderveil;
  if (SF.walkable(lx, ly) || !SF.walkable(ash.x, ash.y) || !SF.walkable(dock.x, dock.y)) {
    fail("rescue fallback ground is not where the vault seal left it");
  }
  function fallFrom(checkpoint) {
    probe.player.x = lx;
    probe.player.y = ly;
    probe.player.px = lx;
    probe.player.py = ly;
    probe.player.safeX = lx;
    probe.player.safeY = ly;
    probe.player.hp = 40;
    probe.player.maxHp = 40;
    probe.player.iFrames = 0;
    probe.player.fall = 0.3;
    probe.player.dashT = 0;
    probe.player.grappleT = 0;
    probe.player.hx = 0;
    probe.player.hy = 0;
    probe.checkpoint = checkpoint;
    probe.checkpoints = { cinderveil: checkpoint };
    SF.rescue(probe.player);
    const landed = { x: probe.player.x, y: probe.player.y, hp: probe.player.hp };
    let i;
    for (i = 0; i < 80; i++) SF.updatePlayer(0.02);
    return landed;
  }
  const toCheckpoint = fallFrom({ x: ash.x, y: ash.y, island: "cinderveil", kind: "post" });
  if (Math.hypot(toCheckpoint.x - ash.x, toCheckpoint.y - ash.y) > 1) {
    fail("rescue ignored a walkable checkpoint");
  }
  if (toCheckpoint.hp !== 36 || probe.player.hp !== 36) fail("rescue from sealed ground looped the damage");
  if (Math.hypot(probe.player.x - ash.x, probe.player.y - ash.y) > 1) fail("rescue left the checkpoint");
  const toDock = fallFrom({ x: lx, y: ly, island: "cinderveil", kind: "post" });
  if (Math.hypot(toDock.x - dock.x, toDock.y - dock.y) > 1) fail("rescue skipped the dock when the checkpoint was sealed");
  if (toDock.hp !== 36 || probe.player.hp !== 36) fail("rescue from a sealed checkpoint looped the damage");
  if (Math.hypot(probe.player.x - dock.x, probe.player.y - dock.y) > 1) fail("rescue left the dock");
  SF.mountIsland(savedIsland || "emberhold");
  SF.state = savedState;
}

function finishTalk(state) {
  let guard = 0;
  while (state.mode === "dialogue" && guard < 80) {
    if (!state.dialogue) break;
    state.dialogue.lock = 0;
    if (state.dialogue.phase === "choice") SF.chooseDialogue(0);
    else SF.advanceDialogue();
    guard += 1;
  }
  if (state.mode === "dialogue") fail("talk did not finish " + (state.dialogue && state.dialogue.id));
}

function needMarker(label) {
  const goal = SF.objectivePoint(SF.state);
  if (!goal) fail("missing marker for " + label + " (" + SF.state.quest + ")");
}

const body = { x: 12, y: 24, fx: 1, fy: 0, hp: 40, maxHp: 40, xp: 0, level: 1, atk: 12, shardstep: false };
const v1Gather = SF.fresh();
if (!SF.applySave(v1Gather, { v: 1, quest: "gather", shardsHeld: 3, flags: { kestrelHint: true }, player: body, enemies: [] })) {
  fail("v1 gather save was rejected");
}
if (v1Gather.quest !== "gather" || v1Gather.flags.sailUnlocked) fail("v1 gather was migrated");

const v1Sail = SF.fresh();
if (!SF.applySave(v1Sail, { v: 1, quest: "hooked", flags: { lampLit: true }, player: Object.assign({}, body, { shardstep: true }), enemies: [] })) {
  fail("v1 hooked save was rejected");
}
if (v1Sail.quest !== "hooked" || !v1Sail.flags.sailUnlocked) fail("v1 hooked did not stay hooked with sailing open");

const v1Road = SF.fresh();
SF.applySave(v1Road, { v: 1, quest: "stirring", flags: { lampLit: true }, player: body, enemies: [] });
if (v1Road.quest !== "stirring" || !v1Road.flags.sailUnlocked) fail("v1 stirring did not keep its name");

if (SF.dialogueNodes["cinderveil.kestrel.arrive"].onEnd !== "cinder_land") fail("arrival does not land the skiff");
if (SF.dialogueNodes["cinderveil.hesk.rumor"].onEnd !== "meet_hesk") fail("Hesk is not remembered");

const road = freshPlay();
road.flags.lampLit = true;
road.player.shardstep = true;
road.quest = "stirring";
road.player.x = SF.NPCS[1].x;
road.player.y = SF.NPCS[1].y;
SF.tryInteract();
finishTalk(road);
if (road.quest !== "hooked" || !road.flags.sailUnlocked || road.mode !== "sailmenu") fail("sail menu did not open");
needMarker("sail");
SF.startVoyage("cinderveil");
if (context.Music.current() !== "sail") fail("the crossing did not take the sail theme");
if (road.mode !== "dialogue" || !road.dialogue || road.dialogue.id !== "cinderveil.sail.depart" || !road.voyageTalk) {
  fail("the crossing did not start with the sail scene");
}
finishTalk(road);
if (SF.islandId !== "cinderveil" || road.quest !== "quay" || !road.flags.metCinderKestrel || road.pendingTalk) {
  fail("landing did not reach Lowmoor Quay " + SF.islandId + " " + road.quest + " " + road.pendingTalk);
}
if (!context.Music || context.Music.current() !== "cinderveil") fail("Cinderveil did not take the theme");
needMarker("quay");

const tamsin = SF.npcById("tamsin");
road.player.x = tamsin.x;
road.player.y = tamsin.y;
SF.tryInteract();
finishTalk(road);
if (road.quest !== "cogs" || !road.flags.cogsStarted) fail("cogs did not start");
needMarker("cogs");
["cog-link", "cog-ash", "cog-lip"].forEach((id) => {
  const cog = SF.PICKUPS.find((p) => p.id === id);
  SF.collectPickup(cog);
});
if (road.cogs !== 3) fail("cog count " + road.cogs);
SF.tryInteract();
finishTalk(road);
if (!road.player.grapple || road.quest !== "vault") fail("grapple was not granted");
needMarker("vault");
checkVaultGate();
checkRescueFallback();

const ilsaFirst = SF.npcById("ilsa");
road.player.x = ilsaFirst.x;
road.player.y = ilsaFirst.y;
SF.tryInteract();
finishTalk(road);
if (!road.flags.vaultOpen || road.quest !== "trial") fail("Ilsa did not open the vault");
needMarker("trial");

const cliffHook = SF.HOOKS.find((h) => h.id === "hook1-cliff");
const ledgeHook = SF.HOOKS.find((h) => h.id === "hook1-ledge");
road.player.x = cliffHook.x;
road.player.y = cliffHook.y;
road.player.fx = 0;
road.player.fy = -1;
road.player.grappleCd = 0;
road.player.safeX = cliffHook.x;
road.player.safeY = cliffHook.y;
const heardSfx = [];
const origSfx = context.Sfx.play.bind(context.Sfx);
context.Sfx.play = (name, opts) => {
  heardSfx.push(name);
  return origSfx(name, opts);
};
if (!SF.fireGrapple(road.player, { x: 0, y: -1 })) fail("first hook did not fire");
if (heardSfx.indexOf("grapple") < 0 || heardSfx.indexOf("pull") < 0) fail("the hook was silent");
let hops = 0;
while (road.player.grappleT > 0 && hops < 40) {
  SF.update(0.02);
  hops += 1;
}
if (!SF.walkable(road.player.x, road.player.y) || SF.dist(road.player.x, road.player.y, ledgeHook.x, ledgeHook.y) > 36) {
  fail("first hook missed the vault lip " + road.player.x + "," + road.player.y);
}
if (heardSfx.indexOf("latch") < 0) fail("the hook did not latch");

const upHook = SF.HOOKS.find((h) => h.id === "hook2-ledge");
const vaultHook = SF.HOOKS.find((h) => h.id === "hook2-vault");
road.player.x = upHook.x;
road.player.y = upHook.y;
road.player.fx = 0;
road.player.fy = -1;
road.player.grappleCd = 0;
road.player.safeX = upHook.x;
road.player.safeY = upHook.y;
road.player.hp = road.player.maxHp;
if (!SF.fireGrapple(road.player, { x: 0, y: -1 })) fail("vault hook did not fire");
hops = 0;
while (road.player.grappleT > 0 && hops < 40) {
  SF.update(0.02);
  hops += 1;
}
if (!SF.walkable(road.player.x, road.player.y) || SF.dist(road.player.x, road.player.y, vaultHook.x, vaultHook.y) > 36) {
  fail("vault hook missed the heart " + road.player.x + "," + road.player.y);
}
SF.update(0.02);
if (road.quest !== "seal") fail("the heart did not become the seal step");
needMarker("seal");

const mouth = SF.TEXTS.find((t) => t.id === "maw-mouth");
road.party.members.wayfarer.xp = SF.xpForLevel(8);
SF.levelMemberToXp(road, "wayfarer");
SF.syncFieldVitals(road);
road.player.hp = road.player.maxHp;
road.inventory.tonic = (road.inventory.tonic || 0) + 4;
road.player.x = mouth.x;
road.player.y = mouth.y;
SF.tryInteract();
if (!road.dialogue || road.dialogue.id !== "cinderveil.maw.prefight") fail("the Maw did not speak");
finishTalk(road);
const maw = road.enemies.find((e) => e.kind === "maw");
if (!road.flags.mawFight || !maw || maw.dormant || road.quest !== "maw") fail("the Maw did not wake");
if (context.Music.current() !== "boss") fail("the Maw did not take the boss theme");
needMarker("maw");
if (!road.battle || road.battle.id !== "boss_cinder_maw" || road.battle.canFlee) fail("the Maw talk did not start a locked fight");
if (SF.FOES.cinder_maw.hp !== 620 || SF.FOES.cinder_maw.atk !== 12 || SF.FOES.cinder_maw.mag !== 11 || SF.FOES.cinder_maw.def !== 13) {
  fail("Cinder Maw stats drifted from the Act 1 tune");
}
SF.Battle.instant = true;
const storyMaw = SF.Battle.autoResolve(120);
if (storyMaw !== "win") fail("the Maw did not fall (" + storyMaw + ")");
if (!road.flags.mawDead || road.quest !== "relight") fail("the Maw win did not continue");
if (!road.dialogue || road.dialogue.id !== "cinderveil.maw.defeated") {
  fail("the Maw did not fall");
}
finishTalk(road);
needMarker("relight");

road.shardsHeld = 2;
road.player.x = SF.LAMP.x;
road.player.y = SF.LAMP.y;
SF.tryInteract();
if (!road.dialogue || road.dialogue.id !== "inspect.cinder_lamp") fail("two shards should only inspect the lamp");
finishTalk(road);
if (road.flags.cinderLit) fail("two shards lit the core");
road.shardsHeld = 3;
SF.tryInteract();
if (!road.dialogue || road.dialogue.id !== "cinderveil.lamp.relit") fail("the core did not relight");
finishTalk(road);
if (!road.flags.cinderLit || road.shardsHeld !== 0) fail("the lamp did not take its shards");
if (road.flags.cantor_choice !== "spare" || road.quest !== "act1" || !road.flags.epilogueHeard || road.mode !== "play") {
  fail("Spare did not play through to the quay " + road.quest + " " + road.mode + " " + road.flags.cantor_choice);
}
if (SF.objectivePoint(road)) fail("Act 1 should rest without a marker");
if (SF.islandId !== "cinderveil") fail("the epilogue left Cinderveil");

const yanked = freshPlay();
SF.mountIsland("emberhold");
yanked.island = "emberhold";
yanked.enemies = [{
  id: "yank-wisp", kind: "wisp", x: yanked.player.x + 80, y: yanked.player.y,
  alive: true, dying: 0, dormant: false, hp: 10, maxHp: 10, r: 13, homeX: 0, homeY: 0
}];
yanked.player.grapple = true;
yanked.player.fx = 1;
yanked.player.fy = 0;
yanked.player.grappleCd = 0;
if (!SF.fireGrapple(yanked.player, { x: 1, y: 0 })) fail("could not hook a small foe");
if (yanked.player.grapplePull !== "yank") fail("small foe was not pulled");
SF.mountIsland("emberhold");

const gate = freshPlay();
SF.mountIsland("cinderveil");
gate.island = "cinderveil";
gate.enemies = SF.makeEnemies();
gate.player.grapple = false;
gate.player.x = SF.npcById("ilsa").x;
gate.player.y = SF.npcById("ilsa").y;
SF.tryInteract();
if (!gate.dialogue || gate.dialogue.id !== "cinderveil.ilsa.doubt") fail("Ilsa skipped her first doubt");
finishTalk(gate);
if (!gate.flags.ilsa_doubt) fail("Ilsa's doubt did not stick");
SF.tryInteract();
if (!gate.dialogue || gate.dialogue.id !== "bark.ilsa.no_grapple") fail("Ilsa let someone cross without a grapple");
SF.mountIsland("emberhold");

const past = SF.fresh();
if (!SF.applySave(past, {
  v: 2,
  quest: "cantor",
  island: "cinderveil",
  shardsHeld: 0,
  flags: {
    lampLit: true,
    shardstep: true,
    mawDead: true,
    cinderLit: true,
    vaultOpen: true,
    grapple: true,
    metCantor: true,
    heardChoir: true
  },
  discovered: { hollow: true },
  player: Object.assign({}, body, { x: 1450, y: -20, grapple: true, shardstep: true }),
  enemies: []
})) fail("past-boss save was rejected");
if (!past.flags.met_cantor) fail("a hollow meeting was not kept");
past.mode = "play";
SF.state = past;
SF.update(0.05);
if (!past.dialogue || past.dialogue.id !== "cinderveil.cantor.confront" || !past.approach) {
  fail("a save past the Maw did not bring the Cantor up");
}
const greeted = past.dialogue.lines.map((line) => SF.lineText(line)).join("\n");
if (!greeted.includes("Hello again") || greeted.includes("I've wanted to meet you")) {
  fail("the Cantor did not remember the hollow " + greeted);
}
const opening = past.dialogue.full;
SF.advanceDialogue();
if (!past.dialogue || past.dialogue.full !== opening || past.dialogue.i !== 0 || !past.approach) {
  fail("a tap cut the Cantor off while they were walking");
}
past.approach.t = past.approach.dur;
SF.update(0.2);
if (past.approach || !past.dialogue || past.dialogue.i !== 0 || past.dialogue.full !== opening) {
  fail("the walk skipped the Cantor's entrance");
}

const mid = SF.fresh();
if (!SF.applySave(mid, {
  v: 2,
  quest: "cantor",
  island: "cinderveil",
  flags: { lampLit: true, mawDead: true, cinderLit: true, cantor_choice: "listen" },
  player: Object.assign({}, body, { x: 20, y: 90 }),
  enemies: []
})) fail("mid-reply save was rejected");
mid.mode = "play";
SF.state = mid;
SF.update(0.05);
if (!mid.dialogue || mid.dialogue.id !== "cinderveil.cantor.listen") fail("a half-heard reply did not resume");

const quay = SF.fresh();
if (!SF.applySave(quay, {
  v: 2,
  quest: "act1",
  island: "cinderveil",
  flags: { lampLit: true, mawDead: true, cinderLit: true, act1: true, cantor_choice: "refuse", needsEpilogue: true },
  player: Object.assign({}, body, { x: 20, y: 90 }),
  enemies: []
})) fail("epilogue save was rejected");
quay.mode = "play";
SF.state = quay;
SF.update(0.05);
if (!quay.dialogue || quay.dialogue.id !== "cinderveil.kestrel.epilogue_refuse") fail("the quay epilogue did not resume");

const done = SF.fresh();
if (!SF.applySave(done, {
  v: 1,
  quest: "act1",
  flags: { lampLit: true, mawDead: true, cinderLit: true, act1: true, cantor_choice: "spare", metCantor: true },
  player: Object.assign({}, body, { x: 20, y: 90 }),
  enemies: []
})) fail("finished v1 save was rejected");
if (!done.flags.cantorGone || done.island !== "cinderveil") fail("a finished act did not stay finished");
done.mode = "play";
SF.state = done;
SF.update(0.05);
if (done.dialogue || done.mode !== "play") fail("a finished act started the Cantor again");

["spare", "listen", "refuse"].forEach((choice) => {
  const branch = freshPlay();
  SF.mountIsland("cinderveil");
  branch.island = "cinderveil";
  SF.startDialogue("cinderveil.cantor.confront");
  let steps = 0;
  let sawEpilogue = false;
  let sawFinale = false;
  while (branch.mode === "dialogue" && steps < 40) {
    if (branch.dialogue.id.indexOf("epilogue_" + choice) >= 0) sawEpilogue = true;
    if (branch.dialogue.id === "cinderveil.act1.finale") sawFinale = true;
    branch.dialogue.lock = 0;
    if (branch.dialogue.phase === "choice") {
      const pick = branch.dialogue.choices.findIndex((c) => c.setFlags && c.setFlags.cantor_choice === choice);
      SF.chooseDialogue(pick);
    } else SF.advanceDialogue();
    steps += 1;
  }
  if (!sawEpilogue || !sawFinale || branch.mode !== "play" || branch.flags.cantor_choice !== choice || !branch.flags.epilogueHeard) {
    fail(choice + " did not reach its epilogue and the end of the act");
  }
  if (!branch.flags.party_kestrel || !branch.flags.party_tamsin) {
    fail(choice + " did not add the party at the end of Act 1");
  }
  const joined = []
    .concat(branch.banner ? [branch.banner] : [])
    .concat(branch.banners || [])
    .map((row) => row.title);
  if (joined.indexOf("Kestrel joined the party.") < 0 || joined.indexOf("Tamsin joined the party.") < 0) {
    fail(choice + " did not announce both companions " + joined.join(" | "));
  }
});
SF.mountIsland("emberhold");

const ids = [
  "em_wisps", "em_brumekin", "em_choirling",
  "cv_ashlings", "cv_cinderhound", "cv_mixed", "boss_cinder_maw",
  "sm_saltwisps", "sm_drowned", "sm_gulls", "sm_mixed", "boss_tidewyrm",
  "hs_choir_patrol", "hs_sentinel", "sea_hush_raiders"
];
ids.forEach((id) => {
  const enc = SF.ENCOUNTERS[id];
  if (!enc || !enc.foes || !enc.foes.length || !enc.bg) fail("missing encounter " + id);
  enc.foes.forEach((kind) => {
    if (!SF.FOES[kind]) fail("encounter " + id + " uses unknown foe " + kind);
  });
});
if (SF.ENCOUNTERS.boss_cinder_maw.canFlee !== false || SF.ENCOUNTERS.boss_tidewyrm.canFlee !== false) {
  fail("boss encounters can be fled");
}
["tonic", "hi_tonic", "ether", "phoenix_shard", "smoke_bomb", "ember_salt", "tide_vial", "gale_powder", "shard_dust"].forEach((id) => {
  if (!SF.ITEMS[id]) fail("missing item " + id);
});

const battle = freshPlay();
SF.Battle.instant = true;
SF.Battle.start("em_wisps", { zoneLevel: 3, bg: "emberhold_meadow" });
if (!battle.battle || battle.battle.id !== "em_wisps") fail("meadow fight was not em_wisps");
const soloParty = battle.battle.actors.filter((a) => a.side === "party");
if (soloParty.length !== 1 || soloParty[0].key !== "wayfarer") fail("Act 1 battle was not solo");
if (context.Music.current() !== "battle") fail("battle music did not start");
const order = battle.battle.order || [];
if (order.length < 4) fail("turn strip is short " + order.length);
const actor = battle.battle.actors.find((a) => a.id === battle.battle.actorId);
if (!actor || actor.side !== "party") fail("the first ready actor was not the party");
const foe = battle.battle.actors.find((a) => a.side === "foe" && a.alive);
const hp0 = foe.hp;
SF.Battle.playerAct({ type: "skill", skillId: "attack", targetId: foe.id });
const struck = battle.battle && battle.battle.actors.find((a) => a.id === foe.id);
if (!struck || struck.hp >= hp0) fail("attack did not damage");
if (!struck.revealed || struck.weak !== "shard") fail("a hit did not show the Shard weakness");
if (!battle.battle.log.some((line) => line.indexOf("attacks") >= 0)) fail("attack log missing");
SF.Battle.playerAct({ type: "menu", menu: "skills" });
if (battle.battle.phase !== "skills") fail("skill menu did not open");
const beforeSp = battle.battle.actors.find((a) => a.key === "wayfarer").sp;
SF.Battle.playerAct({ type: "skill", skillId: "shard_bolt", targetId: foe.id });
const afterSp = battle.battle.actors.find((a) => a.key === "wayfarer");
if (!afterSp || afterSp.sp >= beforeSp) fail("Shard Bolt did not spend SP");
if (!SF.giveItem("tonic", 1)) fail("could not give a tonic");
const hurt = battle.battle.actors.find((a) => a.key === "wayfarer");
hurt.hp = Math.max(1, hurt.hp - 20);
const hpBefore = hurt.hp;
SF.Battle.playerAct({ type: "item", itemId: "tonic", targetId: hurt.id });
const healed = battle.battle.actors.find((a) => a.key === "wayfarer");
if (!healed || healed.hp <= hpBefore) fail("tonic did not heal");
SF.Battle.playerAct({ type: "defend" });
if (!battle.battle.log.some((line) => line.indexOf("defends") >= 0)) fail("defend log missing");
const goldBefore = battle.gold;
const outcome = SF.Battle.autoResolve(40);
if (outcome !== "win") fail("wisps were not defeated " + outcome);
if (battle.player.xp < 1) fail("xp was not shared");
if (battle.gold < goldBefore) fail("marks were not awarded");
if (battle.mode === "battle") fail("battle did not return to the field");

const guardTest = freshPlay();
SF.Battle.instant = true;
SF.Battle.start("cv_ash1");
const g = guardTest.battle;
const guardHero = g.actors.find((a) => a.side === "party");
const ash = g.actors.find((a) => a.side === "foe");
guardHero.hp = guardHero.maxHp;
guardHero.alive = true;
ash.hp = ash.maxHp;
ash.alive = true;
guardHero.guard = false;
SF.Battle.applyAction(g, ash, { type: "skill", skillId: "attack", targetId: guardHero.id });
const fullHit = guardHero.maxHp - guardHero.hp;
guardHero.hp = guardHero.maxHp;
guardHero.alive = true;
SF.Battle.applyAction(g, guardHero, { type: "defend" });
if (!guardHero.guard) fail("defend cleared guard before damage");
const guardedBefore = guardHero.hp;
SF.Battle.applyAction(g, ash, { type: "skill", skillId: "attack", targetId: guardHero.id });
const halfHit = guardedBefore - guardHero.hp;
if (!(fullHit > 0) || !(halfHit > 0) || Math.abs(halfHit * 2 - fullHit) > 1) {
  fail("guard damage " + halfHit + " vs full " + fullHit);
}
if (!guardHero.guard) fail("guard dropped when the hit landed");
guardHero.ct = 1000;
ash.ct = 0;
g.phase = "readout";
g.readoutT = 0;
SF.Battle.afterReadout(g);
if (g.actorId !== guardHero.id) fail("defender did not take the next turn");
if (guardHero.guard) fail("guard lasted into the defender's next turn");
console.log("defend halves " + fullHit + " to " + halfHit);

const turn = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_wisps");
let spins = 0;
while (turn.battle && turn.battle.phase !== "menu") {
  if (turn.battle.phase !== "readout") fail("wisps did not reach a menu, phase " + turn.battle.phase);
  SF.Battle.skipReadout();
  if (++spins > 12) fail("hero turn never started");
}
const turnHero = turn.battle.actors.find((a) => a.side === "party");
const turnFoes = turn.battle.actors.filter((a) => a.side === "foe" && a.alive);
if (turn.battle.actorId !== turnHero.id) fail("defend test was not the hero's turn");
const openingHits = turn.battle.log.map((line) => {
  const hit = /takes (\d+) damage/.exec(line);
  return hit ? Number(hit[1]) : 0;
}).filter((n) => n > 0);
if (!openingHits.length) fail("wisps never hit before the hero's turn");
const unguarded = openingHits[0];
function queueFrom(heroCt) {
  const rows = turn.battle.actors.map((a) => ({
    name: a.name,
    ct: a.id === turnHero.id ? heroCt : a.ct,
    spd: a.spd,
    alive: a.alive
  }));
  let steps = 0;
  while (steps++ < 40) {
    const ready = rows.filter((r) => r.alive && r.ct >= 1000);
    if (ready.length) {
      ready.sort((a, c) => c.ct - a.ct);
      return ready[0].name + " @ " + rows.map((r) => r.name + " " + Math.round(r.ct)).join(", ");
    }
    let step = Infinity;
    rows.forEach((r) => {
      if (!r.alive) return;
      const need = (1000 - r.ct) / r.spd;
      if (need < step) step = need;
    });
    rows.forEach((r) => { if (r.alive) r.ct += r.spd * step; });
  }
  return "none";
}
const beforeQueue = queueFrom(320);
const afterPlan = queueFrom(0);
if (!SF.Battle.playerAct({ type: "defend" })) fail("defend did not spend the turn");
if (!turnHero.guard) fail("defend did not raise guard");
if (turnHero.ct > 0) fail("defend gave a head start " + turnHero.ct);
const ctAfterDefend = turnHero.ct;
const barIds = (turn.battle.order || []).slice();
const barNames = barIds.map((id) => {
  const who = turn.battle.actors.find((a) => a.id === id);
  return who ? who.name : id;
});
const future = barIds.slice(1);
const heroAgain = future.indexOf(turnHero.id);
turnFoes.forEach((foe) => {
  const at = future.indexOf(foe.id);
  if (at < 0 || (heroAgain >= 0 && at > heroAgain)) {
    fail("turn bar after defend is " + barNames.join(" > "));
  }
});
const ctLine = turn.battle.actors.map((a) => a.name + " " + Math.round(a.ct)).join(", ");
const guardedHits = [];
const predicted = future.filter((id) => turnFoes.some((foe) => foe.id === id)).slice(0, turnFoes.length);
predicted.forEach((id) => {
  const foe = turnFoes.find((a) => a.id === id);
  if (!turnHero.guard) fail("guard dropped before " + foe.name + " acted");
  const hpBefore = turnHero.hp;
  if (turn.battle.phase !== "readout") fail("expected a readout before " + foe.name);
  SF.Battle.skipReadout();
  const dealt = hpBefore - turnHero.hp;
  if (turn.battle.actorId !== foe.id) fail("bar promised " + foe.name + " but " + turn.battle.actorId + " acted");
  if (!(dealt > 0)) fail(foe.name + " did not hit through guard");
  if (Math.abs(dealt * 2 - unguarded) > 1) fail(foe.name + " hit for " + dealt + " instead of half of " + unguarded);
  if (!turnHero.guard) fail("guard cleared when " + foe.name + " attacked");
  guardedHits.push(foe.name + " " + dealt);
});
if (turn.battle.phase !== "readout") fail("hero turn did not wait for a readout");
SF.Battle.skipReadout();
if (turn.battle.phase !== "menu" || turn.battle.actorId !== turnHero.id) {
  fail("defender's next turn was " + turn.battle.phase + " " + turn.battle.actorId);
}
if (turnHero.guard) fail("guard stayed up into the defender's next turn");
console.log("defend queue before (ct 320): " + beforeQueue);
console.log("defend queue after (ct " + ctAfterDefend + ", " + ctLine + "): " + afterPlan);
console.log("defend bar: " + barNames.join(" > "));
console.log("defend hits: unguarded " + unguarded + ", guarded " + guardedHits.join(", "));

const slow = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_brumekin");
spins = 0;
while (slow.battle && slow.battle.phase !== "menu") {
  if (slow.battle.phase !== "readout") fail("brumekin did not reach a menu");
  SF.Battle.skipReadout();
  if (++spins > 8) fail("brumekin hero turn never started");
}
const slowHero = slow.battle.actors.find((a) => a.side === "party");
const slowFoe = slow.battle.actors.find((a) => a.side === "foe");
slowFoe.ct = 0;
if (!SF.Battle.playerAct({ type: "defend" })) fail("slow-foe defend failed");
if (!(slowHero.ct < 0)) fail("a faster defender still stood at ct " + slowHero.ct + " ahead of a foe at 0");
const slowCt = slowHero.ct;
if (!slowHero.guard) fail("slow-foe defend dropped guard");
const slowHp = slowHero.hp;
SF.Battle.skipReadout();
const slowDealt = slowHp - slowHero.hp;
if (slow.battle.actorId !== slowFoe.id) fail("slow foe did not act before the defender");
if (!(slowDealt > 0) || !slowHero.guard) fail("slow foe hit without guard " + slowDealt);
console.log("defend waits at ct " + slowCt + " so Brumekin hits for " + slowDealt + " while guard is up");

const loss = freshPlay();
loss.gold = 40;
SF.giveItem("ether", 1);
const heldItems = Object.assign({}, loss.inventory);
SF.Battle.instant = true;
SF.Battle.start("em_brumekin");
loss.battle.actors.forEach((a) => { if (a.side === "party") a.hp = 1; });
const brute = loss.battle.actors.find((a) => a.side === "foe");
SF.Battle.playerAct({ type: "skill", skillId: "attack", targetId: brute.id });
while (loss.battle && loss.battle.phase !== "result" && loss.mode === "battle") {
  loss.battle.actors.forEach((a) => { if (a.side === "party") { a.hp = 0; a.alive = false; } });
  if (loss.battle.phase === "menu") SF.Battle.playerAct({ type: "defend" });
  else SF.Battle.skipReadout();
}
if (!loss.battle || loss.battle.phase !== "result" || loss.battle.result.win) fail("a wiped party did not lose");
SF.Battle.confirmResult();
if (loss.mode !== "play") fail("defeat did not return to the field");
if (Math.hypot(loss.player.x - SF.WAKE.x, loss.player.y - SF.WAKE.y) > 2) fail("defeat did not return to the waking stones");
const half = SF.memberStats(loss, "wayfarer").maxHp / 2;
if (loss.player.hp < half - 1 || loss.player.hp > half + 1) fail("defeat HP was not half " + loss.player.hp);
if (loss.gold !== 40) fail("defeat lost marks");
if ((loss.inventory.ether || 0) < (heldItems.ether || 0)) fail("defeat lost an item");

const flee = freshPlay();
SF.Battle.instant = true;
SF.giveItem("smoke_bomb", 1);
SF.Battle.start("em_wisps", { canFlee: true });
SF.Battle.playerAct({ type: "item", itemId: "smoke_bomb" });
if (!flee.battle || flee.battle.phase !== "result" || !flee.battle.result.fled) fail("smoke bomb did not flee");
SF.Battle.confirmResult();
if (flee.mode !== "play") fail("flee did not return to the field");
if ((flee.encounterGrace || 0) < 10) fail("flee did not grant grace steps");

// AUTO_TARGET_SOLE_FOE: one living foe means foe-aimed actions act at once; two still ask.
// input.js is a DOM-free file at load time (the pointer binding waits for a
// document), so it loads here with a silent sound hook.
SF.DrawDeps = SF.DrawDeps || { sfx: () => null };
vm.runInContext(fs.readFileSync("js/battle/input.js", "utf8"), context, { filename: "js/battle/input.js" });
const BattleInputTest = {
  reachMenu: function (st, actorId) {
    let n = 0;
    while (st.battle && (st.battle.phase !== "menu" || (actorId && st.battle.actorId !== actorId))) {
      if (st.battle.phase === "menu") SF.Battle.playerAct({ type: "defend" });
      else if (st.battle.phase === "readout") SF.Battle.skipReadout();
      else fail("auto-target setup never reached a menu: " + st.battle.phase);
      if (++n > 16) fail("auto-target setup spun" + (actorId ? " waiting for " + actorId : ""));
    }
  }
};
if (typeof SF.BattleInput.beginAim !== "function") fail("beginAim is not on SF.BattleInput");
const solo = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(solo);
const soloFoe = solo.battle.actors.find((a) => a.side === "foe");
const soloHp = soloFoe.hp;
SF.Battle.activate("cmd:attack");
if (solo.battle.phase === "target") fail("sole foe still asked for a target");
if (!(soloFoe.hp < soloHp)) fail("sole-foe Attack did not hit the foe");
const pair = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_wisps");
BattleInputTest.reachMenu(pair);
SF.Battle.activate("cmd:attack");
if (pair.battle.phase !== "target") fail("two foes did not ask for a target");
SF.Battle.activate("foe:" + pair.battle.actors.find((a) => a.side === "foe").id);
if (pair.battle.phase === "target") fail("picked target did not act");
SF.BattleFeel.AUTO_TARGET_SOLE_FOE = false;
const soloOff = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(soloOff);
SF.Battle.activate("cmd:attack");
if (soloOff.battle.phase !== "target") fail("flag off should ask for a target");
SF.BattleFeel.AUTO_TARGET_SOLE_FOE = true;
const allyPrompt = freshPlay();
SF.Battle.instant = false;
SF.giveItem("tonic", 1);
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(allyPrompt);
SF.Battle.activate("cmd:item");
SF.Battle.activate("item:tonic");
if (allyPrompt.battle.phase !== "target" || allyPrompt.battle.aim !== "ally") {
  fail("ally item did not ask for an ally");
}
SF.Battle.cancel();
if (allyPrompt.battle.phase !== "menu") fail("cancel did not return to the command menu");
const skillHit = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(skillHit);
const skillFoe = skillHit.battle.actors.find((a) => a.side === "foe");
const skillHp = skillFoe.hp;
SF.Battle.activate("cmd:skill");
SF.Battle.activate("skill:shard_bolt");
if (skillHit.battle.phase === "target") fail("sole-foe skill still asked for a target");
if (!(skillFoe.hp < skillHp)) fail("sole-foe skill did not hit the foe");
const itemHit = freshPlay();
SF.Battle.instant = false;
SF.giveItem("ember_salt", 1);
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(itemHit);
const itemFoe = itemHit.battle.actors.find((a) => a.side === "foe");
const itemHp = itemFoe.hp;
SF.Battle.activate("cmd:item");
SF.Battle.activate("item:ember_salt");
if (itemHit.battle.phase === "target") fail("sole-foe item still asked for a target");
if (!(itemFoe.hp < itemHp)) fail("sole-foe item did not hit the foe");
const cancelMenu = freshPlay();
SF.Battle.instant = false;
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(cancelMenu);
const cancelFoe = cancelMenu.battle.actors.find((a) => a.side === "foe");
const cancelHp = cancelFoe.hp;
SF.Battle.activate("cmd:skill");
if (cancelMenu.battle.phase !== "skills") fail("skill command did not open the list");
SF.Battle.activate("cancel");
if (cancelMenu.battle.phase !== "menu") fail("cancel from the skill list did not return to the command menu");
if (cancelFoe.hp !== cancelHp) fail("cancel from the command menu spent the turn");
const kestrelTurn = freshPlay();
SF.Battle.instant = false;
kestrelTurn.flags.party_kestrel = true;
SF.Battle.start("em_brumekin");
BattleInputTest.reachMenu(kestrelTurn, "p-kestrel");
if (kestrelTurn.battle.actorId !== "p-kestrel") fail("kestrel did not get a turn");
const kestrelFoe = kestrelTurn.battle.actors.find((a) => a.side === "foe");
const kestrelHp = kestrelFoe.hp;
SF.Battle.activate("cmd:attack");
if (kestrelTurn.battle.phase === "target") fail("kestrel still asked for a target");
if (!(kestrelFoe.hp < kestrelHp)) fail("kestrel Attack did not hit the foe");
console.log("auto-target ok");

const levels = freshPlay();
SF.Battle.instant = true;
levels.party.members.wayfarer.xp = SF.XP_NEED[1] - 1;
SF.syncFieldVitals(levels);
SF.Battle.start("em_wisps");
const winLv = SF.Battle.autoResolve(40);
if (winLv !== "win") fail("level-up fight did not win");
if (levels.party.members.wayfarer.level < 2) fail("did not level up");
if (!SF._lastResult.levels.length || SF._lastResult.levels[0].name !== "Wayfarer") fail("level-up result missing");
const lvRow = SF._lastResult.levels[0];
["hp", "sp", "atk", "def", "mag", "spd"].forEach((key) => {
  if (!lvRow[key] || lvRow[key].length !== 2) fail("level-up omitted " + key);
});
if (!SF.skillsAt("wayfarer", levels.party.members.wayfarer.level).includes("scan") && levels.party.members.wayfarer.level < 2) {
  fail("scan learn check broke");
}

const shop = freshPlay();
shop.gold = 100;
if (!SF.shopBuy("tonic") || shop.gold !== 70 || (shop.inventory.tonic || 0) < 1) fail("shop buy failed");
const beforeSell = shop.inventory.tonic;
if (!SF.shopSell("tonic") || shop.inventory.tonic === beforeSell) fail("shop sell failed");
if (!SF.giveItem("cloth_wrap", 1)) fail("no cloth wrap");
const def0 = SF.memberStats(shop, "wayfarer").def;
if (!SF.equipItem("wayfarer", "armor", "cloth_wrap")) fail("could not equip");
if (SF.memberStats(shop, "wayfarer").def !== def0 + 3) fail("armor did not add defense");
if (SF.equipItem("wayfarer", "weapon", "gale_pistol")) fail("Kestrel's pistol equipped on the Wayfarer");

const old = SF.fresh();
const oldBody = { x: 12, y: 24, fx: 1, fy: 0, hp: 20, maxHp: 40, xp: 110, level: 4, atk: 16, shardstep: true };
if (!SF.applySave(old, {
  v: 2,
  quest: "quay",
  island: "cinderveil",
  flags: { lampLit: true, metCinderKestrel: true, grapple: true },
  player: Object.assign({}, oldBody, { grapple: true }),
  enemies: []
})) fail("v0.2 save was rejected");
if (old.flags.party_kestrel || old.flags.party_tamsin) fail("a mid-Act 1 save joined the party");
const finishedAct = SF.fresh();
if (!SF.applySave(finishedAct, {
  v: 2,
  quest: "act1",
  island: "cinderveil",
  flags: { lampLit: true, mawDead: true, act1: true, epilogueHeard: true, cantor_choice: "spare" },
  player: Object.assign({}, oldBody, { x: 20, y: 90 }),
  enemies: []
})) fail("finished Act 1 save was rejected");
if (!finishedAct.flags.party_kestrel || !finishedAct.flags.party_tamsin) fail("a finished Act 1 did not add the party");
const finishedTitles = (finishedAct.banners || []).map((row) => row.title);
if (finishedTitles.indexOf("Kestrel joined the party.") < 0 || finishedTitles.indexOf("Tamsin joined the party.") < 0) {
  fail("a finished Act 1 did not announce the party " + finishedTitles.join(" | "));
}
if (finishedAct.party.members.kestrel.level !== finishedAct.party.members.wayfarer.level) {
  fail("Kestrel did not match the Wayfarer's level");
}
const again = SF.fresh();
finishedAct.mode = "play";
const dumpedAct = JSON.parse(JSON.stringify(SF.exportState(finishedAct)));
if (!SF.applySave(again, dumpedAct)) fail("a finished Act 1 did not save");
const againTitles = (again.banners || []).map((row) => row.title);
if (againTitles.indexOf("Kestrel joined the party.") >= 0) fail("the join banner repeated on the next load");
if (old.party.members.wayfarer.level < 4 || old.party.members.wayfarer.level > 6) {
  fail("v0.2 xp did not become a sensible level " + old.party.members.wayfarer.level);
}
if (!old.inventory.tonic || old.gold == null) fail("migrated save has no pack");
const round = SF.fresh();
round.mode = "play";
SF.state = round;
round.gold = 15;
round.inventory = { ether: 2 };
round.party.members.wayfarer.xp = 40;
SF.levelMemberToXp(round, "wayfarer");
SF.syncFieldVitals(round);
const dumped = JSON.parse(JSON.stringify(SF.exportState(round)));
if (dumped.v !== 4 || dumped.gold !== 15) fail("v4 export dropped marks");
const loaded = SF.fresh();
if (!SF.applySave(loaded, dumped)) fail("v3 save was rejected");
if (loaded.gold !== 15 || (loaded.inventory.ether || 0) !== 2) fail("v3 inventory did not round-trip");
if (loaded.party.members.wayfarer.level !== round.party.members.wayfarer.level) fail("v3 level did not round-trip");

const roadFight = freshPlay();
SF.Battle.instant = true;
SF.mountIsland("emberhold");
roadFight.island = "emberhold";
roadFight.flags.metMaren = true;
roadFight.flags.shard_sense = true;
["em_wisps", "em_wisps", "em_wisp1", "em_brumekin", "em_wisps", "em_brume_wisp", "em_choirling", "em_wisps"].forEach((id) => {
  SF.Battle.start(id, { zoneLevel: id === "em_choirling" || id === "em_brume_wisp" ? 5 : 3, fixed: id === "em_choirling", carrier: id === "em_brume_wisp", carrierRegion: id === "em_brume_wisp" ? "scar" : null });
  const end = SF.Battle.autoResolve(50);
  if (end !== "win") fail("could not win " + id + " (" + end + ")");
});
const emberLevel = roadFight.party.members.wayfarer.level;
if (emberLevel < 4 || emberLevel > 6) fail("Emberhold fights landed at level " + emberLevel);
if (roadFight.flags.party_kestrel || roadFight.flags.party_tamsin) fail("Emberhold joined a companion");
roadFight.flags.sailUnlocked = true;
SF.startVoyage("cinderveil");
if (roadFight.flags.party_kestrel || roadFight.flags.party_tamsin) fail("the first sail joined the party");
(SF._dlgListeners.grant_grapple || []).forEach((fn) => fn("grant_grapple"));
if (roadFight.flags.party_tamsin || roadFight.flags.party_kestrel) fail("the grapple gift joined the party");
roadFight.mode = "play";
roadFight.dialogue = null;
SF.mountIsland("cinderveil");
roadFight.island = "cinderveil";
["cv_ashlings", "cv_ash1", "cv_mixed", "cv_cinderhound", "cv_ashlings", "cv_mixed", "cv_ashlings", "cv_ash1", "cv_mixed", "cv_cinderhound", "cv_ashlings", "cv_mixed", "cv_hounds", "cv_cinderhound"].forEach((id) => {
  SF.Battle.start(id, { zoneLevel: id === "cv_hounds" || id === "cv_cinderhound" ? 8 : 7 });
  const partyNow = roadFight.battle.actors.filter((a) => a.side === "party");
  if (partyNow.length !== 1) fail("a Cinderveil fight was not solo");
  const end = SF.Battle.autoResolve(60);
  if (end !== "win") fail("could not win " + id + " (" + end + ") lv " + roadFight.party.members.wayfarer.level);
});
const preMaw = roadFight.party.members.wayfarer.level;
if (preMaw < 7 || preMaw > 9) fail("Act 1 was not about level 8 before the Maw (" + preMaw + ")");
roadFight.enemies = SF.makeEnemies();
const mawFoe = roadFight.enemies.find((e) => e.kind === "maw");
if (!mawFoe) fail("the Maw is not on the map");
mawFoe.dormant = false;
roadFight.flags.mawFight = true;
roadFight.touchCd = 0;
if (!SF.touchFoe(mawFoe)) fail("could not touch the Maw");
const mawParty = roadFight.battle && roadFight.battle.actors.filter((a) => a.side === "party");
if (!mawParty || mawParty.length !== 1 || mawParty[0].key !== "wayfarer") fail("the Maw was not a solo fight");
if (!roadFight.battle.order || roadFight.battle.order.length < 4) fail("the solo Maw hid the turn strip");
if (!roadFight.battle || roadFight.battle.id !== "boss_cinder_maw" || roadFight.battle.canFlee) {
  fail("the Maw fight was not a locked boss");
}
if (context.Music.current() !== "boss") fail("the Maw did not use the boss theme");
const mawEnd = SF.Battle.autoResolve(80);
if (mawEnd !== "win") fail("the party could not beat the Maw at level " + preMaw);
if (!roadFight.flags.mawDead || roadFight.quest !== "relight") fail("the Maw win did not continue Act 1");
const seenPhase = SF._lastResult && roadFight.flags.mawDead;
if (!seenPhase) fail("maw result missing");

SF.mountIsland("emberhold");

const worldIssues = SF.auditWorld();
if (worldIssues.length) {
  console.error(worldIssues.join("\n"));
  process.exit(1);
}
if (SF.islandId !== "emberhold") fail("auditWorld did not restore Emberhold");

SF.seaFightChance = 0;
const locked = freshPlay();
locked.flags.sailUnlocked = true;
locked.flags.lampLit = true;
locked.flags.act1 = false;
SF.startVoyage("saltmere");
if (SF.islandId !== "emberhold" || locked.voyage) fail("Saltmere opened before Act 1");
SF.startVoyage("highspire");
if (locked.voyage) fail("Highspire opened before Act 1");
if (SF.destinationOpen("gullrock") || SF.destinationOpen("drift")) fail("optional islets opened before Act 1");
SF.startVoyage("gullrock");
if (locked.voyage) fail("Gullrock opened before Act 1");
SF.startVoyage("drift");
if (locked.voyage) fail("the Drift Market opened before Act 1");

const trip = freshPlay();
trip.flags.sailUnlocked = true;
trip.flags.act1 = true;
trip.flags.lampLit = true;
trip.flags.metCinderKestrel = true;
SF.startVoyage("saltmere");
if (trip.mode === "voyage" || trip.voyage) fail("Saltmere sailed during the hold");
if (SF.destinationOpen("gullrock") || SF.destinationOpen("drift") || SF.destinationOpen("saltmere") || SF.destinationOpen("highspire")) {
  fail("Act 2 islands opened during the hold");
}
["gullrock", "drift", "saltmere", "highspire"].forEach((id) => {
  if (SF.destinationLockText(id) !== "Coming soon") fail(id + " was not marked Coming soon");
});
SF.mountIsland("saltmere");
trip.island = "saltmere";
if (!SF.walkable(SF.DOCKS.saltmere.x, SF.DOCKS.saltmere.y)) fail("Saltmere dock is not walkable");
if (SF.zoneAt(SF.DOCKS.saltmere.x, SF.DOCKS.saltmere.y).name !== "Saltmere") fail("Saltmere did not name the town");

const holt = SF.npcById("holt");
trip.player.x = holt.x;
trip.player.y = holt.y;
trip.mode = "play";
SF.tryInteract();
if (trip.dialogue || trip.mode === "dialogue") fail("Holt's pending line was reachable");
finishTalk(trip);

const worldNpcs = [];
["saltmere", "highspire", "drift"].forEach((id) => {
  SF.ISLANDS[id].npcs.forEach((n) => worldNpcs.push(n));
});
if (worldNpcs.length !== 12) fail("expected 12 new speaking NPCs, saw " + worldNpcs.length);
worldNpcs.forEach((n) => {
  const node = SF.dialogueNodes[n.node];
  const speaker = n.node === "saltmere.kids" ? "Pip and Lark" : n.name;
  if (!node || node.speaker !== speaker || node.lines.length !== 1 || node.lines[0] !== "(Script pending)") {
    fail("placeholder missing for " + (n && n.node));
  }
});

const chest = SF.EXTRAS.find((ex) => ex.id === "chest-sm-town");
trip.player.x = chest.x;
trip.player.y = chest.y;
SF.tryInteract();
if (SF.itemCount("tonic") !== 1 || SF.itemCount("ether") !== 1 || !trip.picked[chest.id]) {
  fail("town chest did not give its items");
}
SF.tryInteract();
if (SF.itemCount("tonic") !== 1) fail("chest paid twice");
const chestSave = JSON.parse(JSON.stringify(SF.exportState(trip)));
const chestBack = SF.fresh();
if (!SF.applySave(chestBack, chestSave) || chestSave.v !== 4) fail("chest save was rejected");
if (!chestBack.picked[chest.id] || (chestBack.inventory.tonic || 0) !== 1) fail("chest did not stay open in the save");
SF.state = trip;

SF.mountIsland("saltmere");
trip.island = "saltmere";
SF.state = trip;
trip.enemies = SF.makeEnemies();
trip.gold = 200;
const stall = SF.EXTRAS.find((ex) => ex.id === "sm-shop");
SF.openShop(stall);
if (trip.mode !== "shop") fail("shop did not open");
if (!SF.buyFromShop("tonic")) fail("could not buy a tonic");
if (trip.gold !== 170 || SF.itemCount("tonic") !== 2) fail("buy did not charge the catalog price " + trip.gold);
trip.gold = 0;
if (SF.buyFromShop("ether")) fail("bought an ether with no marks");
if (SF.shopBuy("ether")) fail("shopBuy took an ether with no marks");
if (!SF.sellToShop("tonic")) fail("could not sell a tonic");
if (trip.gold !== 15 || SF.itemCount("tonic") !== 1) fail("sell price was wrong " + trip.gold);
SF.closeWorldPanel();

const inn = SF.EXTRAS.find((ex) => ex.id === "sm-inn");
const wyrm = trip.enemies.find((e) => e.kind === "tidewyrm");
if (!wyrm) fail("the Tidewyrm is missing");
if (trip.enemies.some((e) => e.encounter === "sm_saltwisps")) fail("Saltmere still has field trash");
wyrm.alive = false;
wyrm.hp = 0;
trip.flags.tidewyrmDead = true;
trip.player.hp = 4;
trip.player.x = inn.x;
trip.player.y = inn.y;
SF.tryInteract();
if (trip.mode !== "inn") fail("inn prompt did not open");
SF.restAtInn(inn);
if (trip.player.hp !== trip.player.maxHp) fail("rest did not fill heart");
if (trip.mode !== "play") fail("rest left the inn open");
const wyrmBack = trip.enemies.find((e) => e.kind === "tidewyrm");
if (wyrmBack.alive || !trip.flags.tidewyrmDead) fail("the Tidewyrm respawned");
const innSave = SF.readSave();
if (!innSave || innSave.v !== 4 || innSave.player.hp !== trip.player.maxHp) fail("inn did not save");

const hooked = freshPlay();
hooked.flags.act1 = true;
hooked.flags.sailUnlocked = true;
hooked.player.grapple = true;
SF.mountIsland("saltmere");
hooked.island = "saltmere";
hooked.enemies = SF.makeEnemies();
hooked.player.x = -242;
hooked.player.y = 30;
hooked.player.fx = -1;
hooked.player.fy = 0;
hooked.player.grappleCd = 0;
hooked.player.safeX = -242;
hooked.player.safeY = 30;
if (!SF.fireGrapple(hooked.player, { x: -1, y: 0 })) fail("wreck hook did not fire");
let pulls = 0;
while (hooked.player.grappleT > 0 && pulls < 40) {
  SF.update(0.02);
  pulls += 1;
}
if (!SF.walkable(hooked.player.x, hooked.player.y) || hooked.player.x > -400) {
  fail("wreck hook missed the Holdfast " + hooked.player.x + "," + hooked.player.y);
}

SF.mountIsland("highspire");
const gateState = freshPlay();
gateState.flags.act1 = true;
gateState.flags.sailUnlocked = true;
SF.mountIsland("highspire");
gateState.island = "highspire";
gateState.enemies = SF.makeEnemies();
const gateSign = SF.EXTRAS.find((ex) => ex.id === "hs-gate-sign");
gateState.player.x = gateSign.x;
gateState.player.y = gateSign.y;
SF.tryInteract();
if (gateState.mode !== "notice" || !gateState.notice || gateState.notice.text !== "The gate is shut.") {
  fail("the gate scene opened before Saltmere's lamp was lit");
}
SF.closeWorldPanel();
gateState.flags.saltmere_lamp = "lit";
SF.tryInteract();
if (gateState.mode !== "notice" || !gateState.notice || gateState.notice.text !== "Story continues in Act 2") {
  fail("the Highspire gate did not say Act 2 is closed");
}

const sea = freshPlay();
sea.flags.sailUnlocked = true;
sea.flags.act1 = true;
sea.flags.metCinderKestrel = true;
SF.seaFightChance = 1;
SF.startVoyage("cinderveil");
SF.update(1.2);
if (!sea.battle || sea.battle.id !== "sea_hush_raiders" || sea.battle.bg !== "hush_deck" || sea.battle.canFlee !== true || sea.battle.boss) {
  fail("sea fight did not call sea_hush_raiders");
}
sea.battle = null;
sea.voyage = null;
sea.mode = "play";
SF.seaFightChance = 0;

const touch = freshPlay();
touch.flags.act1 = true;
SF.mountIsland("saltmere");
touch.island = "saltmere";
touch.mode = "play";
touch.enemies = SF.makeEnemies();
touch.touchCd = 0;
if (touch.enemies.some((e) => e.id === "sm-wisp-shore")) fail("Saltmere still places a field wisp");
if (!SF.Battle.start("sm_saltwisps", { bg: "saltmere_shore", zoneLevel: 10, canFlee: true })) fail("saltwisp encounter did not start");
if (!touch.battle || touch.battle.id !== "sm_saltwisps" || touch.battle.bg !== "saltmere_shore" || touch.battle.canFlee !== true) {
  fail("saltwisp fight was not sm_saltwisps");
}
touch.battle = null;
touch.mode = "play";
touch.touchCd = 0;
const boss = touch.enemies.find((e) => e.encounter === "boss_tidewyrm");
if (!SF.touchFoe(boss)) fail("Tidewyrm touch did not start a fight");
if (!touch.battle || touch.battle.id !== "boss_tidewyrm" || touch.battle.bg !== "saltmere_wreck" || touch.battle.canFlee !== false || !touch.battle.boss || touch.battle.fieldId !== boss.id) {
  fail("Tidewyrm did not start boss_tidewyrm");
}
if (touch.battle.onWin) touch.battle.onWin();
touch.battle = null;
touch.mode = "play";
if (touch.flags.tidewyrm_dead !== true || touch.flags.tidewyrmDead !== true) fail("the Tidewyrm win did not set tidewyrm_dead");
touch.player.x = SF.LAMP.x;
touch.player.y = SF.LAMP.y;
SF.tryInteract();
if (touch.flags.saltmere_lamp !== "lit") fail("the Saltmere lamp did not light after the Tidewyrm");
SF.seaFightChance = null;
SF.mountIsland("emberhold");

if (SF.xpForFight(11, 3, 3, false) !== 11) fail("even-level XP " + SF.xpForFight(11, 3, 3, false));
if (SF.xpForFight(11, 1, 3, false) !== Math.round(11 * 1.25)) fail("under-level XP");
if (SF.xpForFight(11, 4, 3, false) !== Math.round(11 * 0.5)) fail("gap 1 XP");
if (SF.xpForFight(11, 5, 3, false) !== Math.round(11 * 0.25)) fail("gap 2 XP");
if (SF.xpForFight(11, 6, 3, false) !== Math.max(1, Math.round(11 * 0.1))) fail("gap 3 XP");
if (SF.xpForFight(11, 7, 3, false) !== 1) fail("gap 4 XP");
if (SF.xpForFight(20, 9, 3, true) !== 20) fail("fixed XP was scaled");
const meadowN = SF.simulateEncounterRate("meadow", 800, 1, { metMaren: true });
const litN = SF.simulateEncounterRate("meadow", 800, 1, { metMaren: true, lampLit: true });
if (meadowN < 8 || meadowN > 28) fail("meadow rate felt wrong " + meadowN);
if (litN >= meadowN || litN > 12) fail("a lit lamp did not slow the meadow " + litN + " vs " + meadowN);
if (SF.simulateEncounterRate("cottage", 400, 1, { metMaren: true }) !== 0) fail("the cottage rolled a fight");
if (SF.simulateEncounterRate("meadow", 400, 2, {}) !== 0) fail("the meadow fought before Maren");
const scarEarly = SF.simulateEncounterRate("scar", 500, 3, {});
if (scarEarly < 6 || scarEarly > 28) fail("the Scar was quiet before Maren " + scarEarly);

function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] !== 0x89 || buf.toString("ascii", 1, 4) !== "PNG") return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

const manifest = JSON.parse(fs.readFileSync("manifest.webmanifest", "utf8"));
if (manifest.name !== "Shardfall" || manifest.short_name !== "Shardfall") fail("manifest name");
if (manifest.start_url !== "./" || manifest.scope !== "./" || manifest.id !== "/shardfall/") fail("manifest scope");
if (manifest.display !== "fullscreen") fail("manifest display");
if (!manifest.display_override || manifest.display_override[0] !== "fullscreen" || manifest.display_override[1] !== "standalone") {
  fail("manifest display_override");
}
if (manifest.orientation !== "any") fail("manifest orientation");
if (manifest.background_color !== "#140c28" || manifest.theme_color !== "#140c28") fail("manifest colors");
const iconSizes = {};
for (const icon of manifest.icons) {
  const size = pngSize(icon.src);
  const expected = icon.sizes.split("x").map(Number);
  if (!size || size.w !== expected[0] || size.h !== expected[1]) fail("icon size " + icon.src);
  iconSizes[icon.purpose + ":" + icon.sizes] = true;
}
if (!iconSizes["any:192x192"] || !iconSizes["any:512x512"] || !iconSizes["maskable:512x512"]) fail("manifest icons");
const apple = pngSize("icons/apple-touch-icon.png");
if (!apple || apple.w !== 180 || apple.h !== 180) fail("apple touch icon");

const html = fs.readFileSync("index.html", "utf8");
if (!html.includes('rel="manifest" href="manifest.webmanifest"')) fail("manifest link");
if (!html.includes('rel="apple-touch-icon" href="icons/apple-touch-icon.png"')) fail("apple touch link");
if (!html.includes('src="js/pwa.js"')) fail("pwa script");
if (!html.includes('id="chest"') || !html.includes('id="chest-list"') || !html.includes('id="chest-ok"')) {
  fail("chest popup is missing from the page");
}
const chestCss = fs.readFileSync("css/style.css", "utf8");
if (!chestCss.includes("#chest") || !chestCss.includes(".loot-line")) fail("chest popup has no style");
const sw = fs.readFileSync("sw.js", "utf8");
const gameVersion = readGameVersion(".");
// Renderer modules share art and audio through DrawDeps. The page global is
// only for the browser events a listener has to sit on, and for window.SF,
// which data.js still publishes for the QA tools.
{
  const allow = new Set(["window.addEventListener", "window.removeEventListener"]);
  ["js/world.js"].concat(FIELD_DRAW, BATTLE_DRAW).forEach((file) => {
    fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      const code = line.replace(/\/\*.*?\*\//g, "").replace(/\/\/.*$/, "");
      const uses = code.match(/window\.[A-Za-z_$][\w$]*/g) || [];
      if (!uses.length) return;
      if (uses.every((use) => allow.has(use))) return;
      fail(file + ":" + (i + 1) + " shares through window (" + line.trim() + ")");
    });
  });
}
if (sw.includes('"assets/atlas/')) fail("an atlas path is in the precache list");
["assets/ui/choicebox-panel.png", "assets/ui/choice-cursor.png"].forEach((file) => {
  if (!fs.existsSync(file)) fail("missing " + file);
  if (!sw.includes('"' + file + '"')) fail("precache omits " + file);
});
if (sw.includes("isRuntimeAtlas")) fail("atlas requests have a separate fetch branch");
if (!sw.includes("function cacheFirst") || !sw.includes("caches.match(request)")) fail("runtime cache is not cache-first");
if (!sw.includes("response.ok")) fail("a missing file would be cached");
if (!sw.includes("skipWaiting")) fail("skipWaiting");
if (!sw.includes('cache: "reload"') || !sw.includes("no-store")) fail("install cache bypass");
const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((href) => !/^[a-z]+:/i.test(href));
for (const href of refs.concat(manifest.icons.map((icon) => icon.src))) {
  if (!fs.existsSync(href)) fail("missing asset " + href);
  if (!sw.includes('"' + href + '"')) fail("not precached " + href);
}
if (!sw.includes('"js/pwa.js"')) fail("pwa.js not precached");
if (!sw.includes('"js/content/maps/v2layout.js"')) fail("v2layout not precached");

SF.mountIsland("emberhold");
const spare = SF.fresh();
spare.flags.lampLit = true;
spare.flags.cinderLit = false;
spare.quest = "stirring";
spare.shardsHeld = 1;
spare.player.x = SF.WAKE.x;
spare.player.y = SF.WAKE.y;
SF.state = spare;
if (SF.handMeter(spare) !== "✦ 1 spare") fail("spare meter " + SF.handMeter(spare));
if (SF.lampReserve(spare) !== 0) fail("spare reserve " + SF.lampReserve(spare));

const gather = SF.fresh();
gather.mode = "play";
gather.quest = "gather";
gather.flags.shard_sense = true;
gather.flags.lampLit = false;
gather.flags.carriers = {};
gather.shardsHeld = 2;
gather.player.grapple = false;
gather.player.shardstep = false;
gather.player.x = 84 * 16;
gather.player.y = 48 * 16;
gather.picked["shard-meadow"] = true;
gather.picked["shard-grove"] = true;
SF.state = gather;
SF.mountIsland("emberhold");
const aim = SF.objectivePoint(gather);
const hook = SF.PICKUPS.find((p) => p.id === "shard-hook");
const step = SF.PICKUPS.find((p) => p.id === "shard-step");
if (!aim) fail("gather aim missing");
if (SF.LAMP && Math.hypot(aim.x - SF.LAMP.x, aim.y - SF.LAMP.y) < 8) fail("gather aim pointed at the lamp early");
if (hook && Math.hypot(aim.x - hook.x, aim.y - hook.y) < 8) fail("aim pointed at shard-hook");
if (step && Math.hypot(aim.x - step.x, aim.y - step.y) < 8) fail("aim pointed at shard-step");
let nearShard = null;
let nearD = Infinity;
SF.PICKUPS.forEach((p) => {
  if (p.kind !== "shard" || p.secret || gather.picked[p.id] || !SF.shardReachable(p)) return;
  const d = Math.hypot(gather.player.x - p.x, gather.player.y - p.y);
  if (d < nearD) {
    nearD = d;
    nearShard = p;
  }
});
if (!nearShard || Math.hypot(aim.x - nearShard.x, aim.y - nearShard.y) > 8) {
  fail("gather aim was not the nearest shard " + (aim && aim.x) + "," + (aim && aim.y));
}
if (nearD > SF.SHARD_GLINT && aim.precise !== false) fail("a far shard should be an edge hint");
if (SF.shardReachable(hook)) fail("shard-hook reachable before grapple");
gather.player.grapple = true;
if (!SF.shardReachable(hook)) fail("shard-hook stayed shut after grapple");

const act1Chests = [
  ["emberhold", "chest-orchard", [
    "Found: Tonic \u00d71. Restores 40 HP.",
    "Found: Cloth Wrap \u00d71. Defense +3.",
    "Found: Knife \u00d71. Attack +5. Kestrel can use this.",
    "Found: 20 marks. Spend them in shops."
  ]],
  ["emberhold", "chest-meadow", ["Found: Ether \u00d71. Restores 20 SP."]],
  ["emberhold", "chest-perch", ["Found: Smoke Bomb \u00d71. Leaves a fight. Does not work on a boss."]],
  ["cinderveil", "chest-ash", ["Found: Hi-Tonic \u00d71. Restores 120 HP."]],
  ["cinderveil", "chest-vault", [
    "Found: Phoenix Shard \u00d71. Revives one ally at 40% HP.",
    "Found: Quay Coat \u00d71. Defense +5, Speed +1."
  ]]
];
act1Chests.forEach((spec, index) => {
  const island = spec[0];
  const id = spec[1];
  const lines = spec[2];
  const box = freshPlay();
  SF.mountIsland(island);
  box.island = island;
  box.gold = 0;
  box.inventory = {};
  box.banners = [];
  box.banner = null;
  const chest = (SF.EXTRAS || []).find((ex) => ex.id === id && ex.kind === "chest");
  if (!chest) fail(id + " is missing on " + island);
  box.player.x = chest.x;
  box.player.y = chest.y;
  const px = box.player.x;
  const py = box.player.y;
  const near = SF.nearestInteract();
  if (near && near.kind === "chest" && near.ref && near.ref.id === id) SF.tryInteract();
  else SF.openChest(chest);
  if (box.mode !== "chest" || !box.chestLoot || box.chestLoot.id !== id) fail(id + " did not open a popup");
  const got = (box.chestLoot.rows || []).map((row) => row.line);
  if (got.length !== lines.length || got.some((line, i) => line !== lines[i])) {
    fail(id + " popup was: " + got.join(" | "));
  }
  const fromRows = SF.chestRows(chest).map((row) => row.line);
  if (fromRows.some((line, i) => line !== got[i])) fail(id + " rows drifted from the popup");
  (chest.items || []).forEach((it) => {
    if (SF.itemCount(it.id) !== (it.n || 1)) fail(id + " gave the wrong amount of " + it.id);
  });
  if ((box.gold || 0) !== (chest.marks || 0)) fail(id + " marks were " + box.gold);
  if (!box.picked[id]) fail(id + " did not stay open");
  if (!box.chestAnim || box.chestAnim.id !== id || !(box.chestAnim.dur > 0)) fail(id + " did not play an open animation");
  if ((box.banners || []).some((b) => b.title === "Chest") || (box.banner && box.banner.title === "Chest")) {
    fail(id + " still used a banner");
  }
  const time = box.playTime;
  SF.readMove = () => ({ x: 1, y: 0 });
  SF.update(0.5);
  SF.readMove = () => ({ x: 0, y: 0 });
  if (box.mode !== "chest" || box.player.x !== px || box.player.y !== py || box.playTime !== time) {
    fail(id + " did not pause the game");
  }
  box.chestAnim.start = Date.now() - 1000;
  if (SF.chestOpenT(id) < 1) fail(id + " did not finish opening");
  if (index === 0) {
    SF.reduceMotion = true;
    box.chestAnim.start = Date.now();
    if (SF.chestOpenT(id) !== 1) fail("reduced motion should show the chest open");
    SF.reduceMotion = false;
  }
  SF.closeChest();
  if (box.mode !== "play" || box.chestLoot) fail(id + " popup did not close");
  if (!box.picked[id]) fail(id + " closed the chest sprite");
  SF.openChest(chest);
  if (box.mode === "chest") fail(id + " opened twice");
  (chest.items || []).forEach((it) => {
    if (SF.itemCount(it.id) !== (it.n || 1)) fail(id + " paid twice");
  });
  if ((box.gold || 0) !== (chest.marks || 0)) fail(id + " paid marks twice");
});
SF.mountIsland("emberhold");

{
  const layout = {};
  layout.window = layout;
  layout.console = console;
  layout.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  layout.document = {
    readyState: "complete",
    getElementById: () => null,
    addEventListener() {},
    createElement() { return { getContext: () => null, width: 0, height: 0 }; }
  };
  layout.Art = { battleBg() {}, calm() { return true; } };
  vm.createContext(layout);
  for (const file of [
    "js/data.js", "js/data/field-feel.js", "js/field/dash-forgiveness.js", "js/field/camera-look-ahead.js", "js/data/skills.js", "js/data/items.js", "js/data/party.js",
    "js/data/enemies.js", "js/data/encounters.js", "js/dialogue.js",
    "js/audio.js", "js/music.js", "js/sfx.js", "js/save.js", "js/sim.js",
    "js/battle/events.js", "js/battle/formula.js", "js/battle/state.js",
    "js/battle/timeline.js", "js/battle/ai.js", "js/battle/rewards.js",
    "js/battle/feel.js", "js/battle/resolver.js", "js/battle/battle.js",
    "js/draw/deps.js",
    "js/battle/renderer.js", "js/battle/audio.js"
  ].concat(BATTLE_DRAW)) {
    vm.runInContext(fs.readFileSync(file, "utf8"), layout, { filename: file });
  }
  addGameRoot(layout);
  const L = layout.SF;
  const fake = {
    setTransform() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
    arcTo() {}, closePath() {}, fill() {}, stroke() {}, rect() {}, clip() {},
    fillRect() {}, strokeRect() {}, fillText() {}, translate() {}, ellipse() {}, arc() {},
    measureText(t) { return { width: String(t || "").length * 7 }; },
    imageSmoothingEnabled: false
  };
  const play = L.fresh();
  play.mode = "play";
  L.state = play;
  L.ensureParty(play);
  play.flags.party_kestrel = true;
  play.flags.party_tamsin = true;
  ["wayfarer", "kestrel", "tamsin"].forEach((id) => {
    play.party.members[id].level = 1;
    play.party.members[id].xp = L.xpForLevel(4);
    L.levelMemberToXp(play, id);
    const st = L.memberStats(play, id);
    play.party.members[id].hp = st.maxHp;
    play.party.members[id].sp = st.maxSp;
  });
  play.inventory = { tonic: 4, ether: 2, hi_tonic: 1, ember_salt: 1, tide_vial: 1, gale_powder: 1, phoenix_shard: 1 };
  L.syncFieldVitals(play);
  L.Battle.instant = true;
  if (!L.Battle.start("em_wisps")) fail("layout battle did not start");
  const views = [[915, 412], [412, 915], [640, 360]];
  const bgs = readBackdropCatalog(".").catalog.ids.slice();
  views.forEach(([w, h]) => {
    bgs.forEach((bg) => {
      play.battle.bg = bg;
      play.battle.phase = "menu";
      L.drawBattle(fake, w, h, 1);
      const boxes = L.Battle.partyBoxes || [];
      const stand = L.Battle.stand || {};
      if (boxes.length !== 3) fail("party stand count " + boxes.length + " at " + w + "x" + h);
      const feet = boxes.map((box) => box.feet);
      if (feet.some((f) => f !== feet[0])) fail("party feet split at " + w + "x" + h + " " + bg + " " + feet.join(","));
      if (!(feet[0] > stand.horizon)) fail("party stands above the floor at " + w + "x" + h + " " + bg);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const hit = a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
          if (hit) fail("party sprites overlap at " + w + "x" + h + " " + bg);
        }
      }
    });
  });
  L.drawBattle(fake, 915, 412, 1);
  if (!(L.Battle.stripFace >= 44)) fail("turn icons still tiny at phone width (" + L.Battle.stripFace + ")");
  // Down, Down, Enter right after the menu appears picks Item. Arrows are
  // never dropped. A confirm already held when the menu appeared does not act.
  // A pointer press that began before the menu, or within 250ms, is ignored
  // even if the finger lifts later.
  {
    const menu = play.battle;
    const hero = menu.actors.find((a) => a.side === "party");
    menu.phase = "menu";
    menu.actorId = hero.id;
    menu.sel = 0;
    menu.pending = null;
    menu.menuAppearedAt = L.BattleFeel.now();
    menu._confirmHeldAtMenu = false;
    menu._confirmDown = false;
    menu._padAHeldAtMenu = false;
    L.drawBattle(fake, 915, 412, 1);
    L.Battle.moveSel(1);
    L.Battle.moveSel(1);
    if (menu.sel !== 2) fail("two downs did not reach Item, sel " + menu.sel);
    L.Battle.confirm();
    if (menu.phase !== "items") fail("Enter after two downs did not open items (" + menu.phase + ")");
    menu.phase = "menu";
    menu.sel = 0;
    menu.pending = null;
    menu._confirmHeldAtMenu = true;
    L.Battle.moveSel(1);
    if (menu.sel !== 1) fail("a held confirm blocked arrow navigation");
    L.Battle.confirm();
    if (menu.phase !== "menu" || menu.sel !== 1) fail("a confirm held at menu-open acted");
    menu._confirmHeldAtMenu = false;
    L.Battle.moveSel(1);
    L.Battle.confirm();
    if (menu.phase !== "items") fail("a fresh Enter did not pick Item");
    const appeared = 1000;
    menu.menuAppearedAt = appeared;
    if (!L.Battle.pointerPressIgnored(menu, appeared - 20)) fail("a press that began before the menu was accepted");
    if (!L.Battle.pointerPressIgnored(menu, appeared + 100)) fail("a press inside 250ms of the menu was accepted");
    if (L.Battle.pointerPressIgnored(menu, appeared + 250)) fail("a press at 250ms was dropped");
    if (L.Battle.pointerPressIgnored(menu, appeared + 800)) fail("a press that started after the window was dropped");
    menu.phase = "menu";
    menu.sel = 0;
  }
  const kes = play.battle.actors.find((a) => a.key === "kestrel");
  play.battle.phase = "skills";
  play.battle.actorId = kes.id;
  play.battle.sel = 0;
  play.battle.listScroll = 0;
  L.drawBattle(fake, 915, 412, 1);
  if (!play.battle._rows || play.battle._rows.indexOf("skill:steal") < 0) fail("Kestrel's Steal is missing");
  if (play.battle._rows.indexOf("skill:steal") >= play.battle._visible && !play.battle._moreBelow) {
    fail("Steal is hidden with no scroll hint");
  }
  if (!(play.battle._visible >= 2)) fail("skill list shows " + play.battle._visible);
  if (!play.battle._descBox) fail("skill description has no panel");
  play.battle.phase = "items";
  play.battle.listScroll = 0;
  L.drawBattle(fake, 915, 412, 1);
  if (!(play.battle._visible >= 4)) fail("item list only shows " + play.battle._visible);
  if (play.battle._rows.length > play.battle._visible && !play.battle._moreBelow) fail("item list hides rows with no hint");
}


// CI-recorded proof that check-site fails closed when published guidance
// art is missing. Assembles a temp _site with the same steps as pages.yml,
// expects a pass, then removes one guidance PNG and expects exit 1 plus a
// missing assets/field/... path in the output.
function runCheckSiteFailClosed() {
  const yaml = fs.readFileSync(".github/workflows/pages.yml", "utf8");
  if (!/mkdir -p _site\/assets\/field/.test(yaml) || !/cp -r assets\/field\/\. _site\/assets\/field\//.test(yaml)) {
    fail("pages.yml Assemble site does not copy assets/field/");
  }
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "shardfall-site-"));
  try {
    const assemble = [
      "mkdir -p \"$DEST\"",
      "cp index.html sw.js manifest.webmanifest \"$DEST/\"",
      "cp -r css js icons \"$DEST/\"",
      "mkdir -p \"$DEST/assets/ui\"",
      "cp -r assets/ui/. \"$DEST/assets/ui/\"",
      "mkdir -p \"$DEST/assets/battle\"",
      "cp -r assets/battle/. \"$DEST/assets/battle/\"",
      "mkdir -p \"$DEST/assets/field\"",
      "cp -r assets/field/. \"$DEST/assets/field/\""
    ].join("\n");
    const built = spawnSync("bash", ["-lc", assemble], { env: { ...process.env, DEST: dest }, encoding: "utf8" });
    if (built.status !== 0) fail("pages.yml assemble steps failed: " + ((built.stderr || "") + (built.stdout || "")).trim());
    const passRun = spawnSync(process.execPath, ["tools/check-site.mjs", "--site", dest], { encoding: "utf8" });
    const passOut = ((passRun.stdout || "") + (passRun.stderr || "")).trim();
    if (passRun.status !== 0 || !/check-site: PASS/.test(passOut)) {
      console.log(passOut);
      fail("check-site did not pass on a full pages.yml assemble");
    }
    console.log("check-site full assemble: PASS (exit " + passRun.status + ")");
    const missingRel = "assets/field/guidance/great_lamp/v1/unlit.png";
    fs.rmSync(path.join(dest, missingRel));
    const failRun = spawnSync(process.execPath, ["tools/check-site.mjs", "--site", dest], { encoding: "utf8" });
    const failOut = ((failRun.stdout || "") + (failRun.stderr || "")).trim();
    const missLines = failOut.split("\n").filter((l) => /missing published file assets\/field\//.test(l) || /check-site: FAIL/.test(l));
    if (failRun.status !== 1 || !missLines.some((l) => /missing published file assets\/field\//.test(l))) {
      console.log(failOut);
      fail("check-site did not fail with a missing assets/field/ path after a guidance PNG was removed");
    }
    console.log("check-site after removing " + missingRel + ": FAIL (exit " + failRun.status + ")");
    missLines.forEach((l) => console.log(l));
    console.log("check-site fail-closed ok");
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
}

runCheckSiteFailClosed();

runGroundChecks();

await runAssetChecks();

const ooAudit = spawnSync(process.execPath, ["tools/oo-audit.mjs"], { stdio: "inherit", env: childEnv });
if (ooAudit.status !== 0) process.exit(ooAudit.status || 1);

const ooTamper = spawnSync(process.execPath, ["tools/oo-audit-tamper.mjs"], { stdio: "inherit", env: childEnv });
if (ooTamper.status !== 0) process.exit(ooTamper.status || 1);

const shardCheck = spawnSync(process.execPath, ["tools/shard-check.mjs"], { stdio: "inherit", env: childEnv });
if (shardCheck.status !== 0) process.exit(shardCheck.status || 1);

const battleParity = spawnSync(process.execPath, ["tools/battle-parity.mjs"], { stdio: "inherit", env: childEnv });
if (battleParity.status !== 0) process.exit(battleParity.status || 1);

const stickFingers = spawnSync(process.execPath, ["tools/stick-two-finger.mjs"], { stdio: "inherit", env: childEnv });
if (stickFingers.status !== 0) process.exit(stickFingers.status || 1);

const tapLeak = spawnSync(process.execPath, ["tools/tap-leak.mjs"], { stdio: "inherit", env: childEnv });
if (tapLeak.status !== 0) process.exit(tapLeak.status || 1);

const menuFit = spawnSync(process.execPath, ["tools/menu-fit.mjs"], { stdio: "inherit", env: childEnv });
if (menuFit.status !== 0) process.exit(menuFit.status || 1);

const sceneRouterPage = spawnSync(process.execPath, ["tools/scene-router-check.mjs"], { stdio: "inherit", env: childEnv });
if (sceneRouterPage.status !== 0) process.exit(sceneRouterPage.status || 1);

const battleBackdropPage = spawnSync(process.execPath, ["tools/battle-backdrop-check.mjs"], { stdio: "inherit", env: childEnv });
if (battleBackdropPage.status !== 0) process.exit(battleBackdropPage.status || 1);

const battleFoePage = spawnSync(process.execPath, ["tools/battle-foe-check.mjs"], { stdio: "inherit", env: childEnv });
if (battleFoePage.status !== 0) process.exit(battleFoePage.status || 1);

if (fs.existsSync("assets/atlas/manifest.json")) {
  const skyMask = spawnSync(process.execPath, ["tools/sky-mask.mjs"], { stdio: "inherit", env: childEnv });
  if (skyMask.status !== 0) process.exit(skyMask.status || 1);
} else {
  console.log("sky mask check skipped (no atlas on disk)");
}

async function runAssetChecks() {
  const dataJs = fs.readFileSync("js/data.js", "utf8");
  if (!dataJs.includes('SF.VERSION = "' + gameVersion + '"')) fail("data.js version moved");
  if (!dataJs.includes("Cleaned up a stray grass patch floating in the sky near the start.")) {
    fail("whats new sky grass line");
  }
  if (!dataJs.includes("ChoiceBox panel/cursor art now published to the live site.")) {
    fail("whats new pages ui art line");
  }
  if (!dataJs.includes("Behind the scenes: a guard so code-drawn pictures do not grow. Nothing looks different.")) {
    fail("whats new oo audit line");
  }
  if (!dataJs.includes("Behind the scenes: a VisualObject base and a Game root. Nothing looks different.")) {
    fail("whats new oo02 line");
  }
  if (!dataJs.includes("Behind the scenes: a SceneRouter now picks the title, field and battle screens. Nothing looks different.")) {
    fail("whats new oo03 line");
  }
  if (!dataJs.includes("New painted battle backdrops for the Emberhold meadow and scar.")) {
    fail("whats new oo04 backdrop line");
  }
  if (!dataJs.includes("Painted battle backdrops for the Cinderveil ash fields and the Ember Vault.")) {
    fail("whats new oo05 backdrop line");
  }
  if (!dataJs.includes("Battles hit harder: bigger numbers, hit flashes, WEAK tags and faster enemy turns.")) {
    fail("whats new battle line");
  }
  if (!dataJs.includes("Behind the scenes: new art system groundwork, no visible change")) fail("whats new");
  if (!dataJs.includes("Behind the scenes: packed art is ready for the site, with no visible change.")) {
    fail("whats new atlas line");
  }
  if (!dataJs.includes("New hero sprite on the map.")) fail("whats new hero line");
  if (!dataJs.includes("Emberhold is rebuilt tile by tile in the new art style, with stone stairs and rocky cliffs.")) {
    fail("whats new ground line");
  }
  if (!html.includes("v" + gameVersion)) fail("html version");
  if (!dataJs.includes("Emberhold is fuller, with Kenmi trees, flowers, rocks and a new cottage you can't walk through.")) {
    fail("whats new props line");
  }
  const drawJs = readSources(FIELD_DRAW);
  if (!drawJs.includes('id === "wayfarer"') || !drawJs.includes("SF.spriteRenderer")) {
    fail("the field hero is not routed through the asset registry");
  }
  const assetFiles = [
    "js/assets/manifest.js",
    "js/assets/loader.js",
    "js/assets/sheet.js",
    "js/assets/animator.js",
    "js/assets/registry.js",
    "js/assets/renderer.js",
    "js/assets/rig.js",
    "js/assets/crystal.js"
  ];
  for (const file of assetFiles) {
    if (!fs.existsSync(file)) fail("missing " + file);
    if (!html.includes('src="' + file + '"')) fail("page omits " + file);
    if (!sw.includes('"' + file + '"')) fail("precache omits " + file);
  }

  const asset = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    AbortController
  };
  asset.window = asset;
  asset.Art = {
    frames: [],
    spriteCalls: [],
    frameOf(id, pose, facing, frame) {
      this.frames.push([id, pose, facing, frame]);
      return { id, pose, facing, frame, width: 10, height: 12, _ax: 5, _ay: 11 };
    },
    sprite(ctx, id, x, y, opts) {
      this.spriteCalls.push({ id, x, y, opts });
    }
  };
  vm.createContext(asset);
  for (const file of assetFiles) {
    vm.runInContext(fs.readFileSync(file, "utf8"), asset, { filename: file });
  }
  const A = asset.SF;

  const anim = new A.Animator();
  const down = anim.frame("walk", 0, "down");
  if (down.frame !== 0 || down.dir !== "down" || down.row !== 0 || down.flip || down.name !== "walk.down.0") {
    fail("walk down frame 0 was " + JSON.stringify(down));
  }
  const step = anim.frame("walk", 0.2, "down");
  if (step.frame !== 1 || step.col !== 1) fail("walk at 0.2s was frame " + step.frame);
  const left = anim.frame("walk", 0, "left");
  const right = anim.frame("idle", 0, "right");
  const up = anim.frame("idle", 0.5, "up");
  if (!left.flip || left.dir !== "side" || left.row !== 1 || left.facing !== "left") fail("left was not a flipped side");
  if (right.flip || right.dir !== "side" || right.row !== 1) fail("right was not the side row");
  if (up.dir !== "up" || up.row !== 2 || up.frame !== 3 || up.flip) fail("idle up was " + JSON.stringify(up));
  if (anim.frame("walk", 0.75, "down").frame !== 0) fail("walk did not loop");
  const held = anim.frame("death", 100, "up");
  if (held.frame !== 5 || held.dir !== "up" || held.flip) fail("death did not hold the last up frame");
  if (anim.frame("no-such-clip", 0, "down").clip !== "idle") fail("a missing clip did not fall back to idle");
  const named = new A.Animator({
    walk: {
      fps: 4,
      loop: true,
      names: { down: ["a", "b"], side: ["c"], up: ["d"] }
    }
  });
  const namedFrame = named.frame("walk", 0, "side");
  if (namedFrame.name !== "c" || namedFrame.flip || namedFrame.dir !== "side") {
    fail("named side frame was " + namedFrame.name);
  }

  const sheet = new A.SpriteSheet(null, {
    frames: [{ name: "walk.down.0", x: 1, y: 2, w: 3, h: 4 }],
    grid: { cols: 2, rows: 2, w: 8, h: 8, names: ["a", "b", "c", "d"] }
  });
  if (!sheet.frame("walk.down.0") || sheet.frame("walk.down.0").w !== 3) fail("rect lookup");
  const cell = sheet.frame("c");
  if (!cell || cell.x !== 0 || cell.y !== 8 || cell.w !== 8) fail("grid lookup " + JSON.stringify(cell));
  if (sheet.frame(2).name !== "b") fail("grid order");

  const empty = new A.AssetRegistry(new A.AssetManifest());
  const missed = empty.lookup("wayfarer", { pose: "stand", facing: "left", index: 1 });
  if (missed.ready || missed.codeId !== "wayfarer") fail("empty registry did not fall back");
  const code = empty.codeCanvas(missed);
  if (!code || code.id !== "wayfarer" || asset.Art.frames[0].join("|") !== "wayfarer|stand|left|1") {
    fail("fallback did not ask Art for the code sprite");
  }

  const declared = A.AssetManifest.fromData({
    entries: [{
      key: "hero.field",
      atlas: "assets/atlas/field.png",
      code: "wayfarer",
      anchor: [16, 31],
      frames: [{ name: "walk.down.0", x: 0, y: 0, w: 32, h: 32 }]
    }]
  });
  if (declared.atlasList().join(",") !== "assets/atlas/field.png") fail("atlas list");
  const pending = new A.AssetRegistry(declared);
  const unloaded = pending.lookup("hero.field", { pose: "walk", facing: "down", index: 0 });
  if (unloaded.ready || unloaded.codeId !== "wayfarer") fail("a missing image was treated as loaded");
  pending.noteImage("assets/atlas/field.png", { width: 32, height: 32 });
  const loaded = pending.lookup("hero.field", { name: "walk.down.0" });
  if (!loaded.ready || !loaded.frame || loaded.frame.w !== 32 || loaded.anchor.y !== 31) {
    fail("loaded frame was " + JSON.stringify(loaded.frame));
  }
  const stillCode = pending.lookup("maren");
  if (stillCode.ready || stillCode.codeId !== "maren") fail("an unknown key stopped falling back");

  const renderer = new A.SpriteRenderer(empty);
  const fakeCtx = { imageSmoothingEnabled: true };
  renderer.draw(fakeCtx, "wayfarer", 12, 24, { pose: "stand", facing: "right", frame: 0, scale: 1 });
  const call = asset.Art.spriteCalls[0];
  if (!call || call.id !== "wayfarer" || call.x !== 12 || call.y !== 24 || call.opts.pose !== "stand" || call.opts.scale !== 1) {
    fail("renderer fallback did not call Art.sprite");
  }
  const sheetCtx = {
    imageSmoothingEnabled: true,
    draws: [],
    save() {},
    restore() {},
    translate() {},
    scale() {},
    drawImage(...args) { this.draws.push(args); }
  };
  const sheetRenderer = new A.SpriteRenderer(pending);
  const beforeCalls = asset.Art.spriteCalls.length;
  sheetRenderer.draw(sheetCtx, "hero.field", 0, 0, { scale: 1, frame: 0 });
  if (!sheetCtx.draws.length || sheetCtx.draws[0][1] !== 0 || sheetCtx.draws[0][3] !== 32) {
    fail("sheet frame was not drawn");
  }
  if (asset.Art.spriteCalls.length !== beforeCalls) fail("a loaded frame also drew the code sprite");

  if (A.Animator.rateFor(1) !== 12) fail("full stick was " + A.Animator.rateFor(1) + " fps");
  if (A.Animator.rateFor(0.5) !== 7) fail("half stick was not floored at 7");
  if (A.Animator.rateFor(0) !== 7) fail("walk floor was " + A.Animator.rateFor(0));
  if (A.Animator.rateFor(4) !== 12) fail("a dash magnitude was not capped at the walk rate");
  function walkSeq(hz, seconds, magnitude) {
    const clock = new A.Animator();
    const dt = 1 / hz;
    const ticks = Math.round(hz * seconds);
    const seq = [];
    for (let n = 0; n < ticks; n++) {
      seq.push(clock.pose({
        moving: true,
        facing: "right",
        dt: dt,
        magnitude: magnitude == null ? 1 : magnitude,
        advance: true
      }).frame);
    }
    return seq;
  }
  function walkChanges(seq) {
    let n = 0;
    for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) n++;
    return n;
  }
  function assertNoSkip(seq, label) {
    for (let i = 1; i < seq.length; i++) {
      const step = (seq[i] - seq[i - 1] + 6) % 6;
      if (step !== 0 && step !== 1) fail(label + " skipped " + seq[i - 1] + " to " + seq[i]);
    }
  }
  const at12 = walkSeq(12, 1, 1);
  if (at12.join(",") !== "0,1,2,3,4,5,0,1,2,3,4,5") fail("12 Hz walk was " + at12.join(","));
  for (const hz of [30, 60, 120]) {
    const seq = walkSeq(hz, 2, 1);
    assertNoSkip(seq, hz + " Hz");
    const rate = walkChanges(seq) / 2;
    if (rate < 10.5 || rate > 12.5) fail(hz + " Hz walked at " + rate + " fps");
  }
  const half = walkSeq(60, 2, 0.5);
  assertNoSkip(half, "half stick");
  const halfRate = walkChanges(half) / 2;
  if (halfRate < 6 || halfRate > 8) fail("half stick walked at " + halfRate + " fps");
  const restarted = new A.Animator();
  const contact = restarted.pose({ moving: true, facing: "down", dt: 0, magnitude: 1, advance: true });
  if (contact.frame !== 0) fail("a walk started on frame " + contact.frame);
  restarted.pose({ moving: true, facing: "down", dt: 1 / 12, magnitude: 1, advance: true });
  restarted.pose({ moving: false, facing: "down", advance: true, time: 0 });
  const again = restarted.pose({ moving: true, facing: "down", dt: 0, magnitude: 1, advance: true });
  if (again.frame !== 3) fail("a restart began on frame " + again.frame);
  const pose = new A.Animator();
  function expectPose(state, name, flip) {
    const got = pose.pose(state);
    if (got.name !== name || !!got.flip !== !!flip) {
      fail("pose " + JSON.stringify(state) + " was " + got.name + " flip " + got.flip);
    }
    return got;
  }
  expectPose({ moving: false, facing: "down", time: 0 }, "idle.down.0", false);
  expectPose({ moving: false, facing: "left", time: 0 }, "idle.side.0", true);
  expectPose({ moving: false, facing: "right", time: 0 }, "idle.side.0", false);
  expectPose({ moving: false, facing: "up", time: 0 }, "idle.up.0", false);
  expectPose({ moving: true, facing: "down", distance: 0 }, "walk.down.0", false);
  expectPose({ moving: true, facing: "left", distance: 0 }, "walk.side.0", true);
  expectPose({ moving: true, facing: "right", distance: 0 }, "walk.side.0", false);
  expectPose({ moving: true, facing: "up", distance: 0 }, "walk.up.0", false);
  expectPose({ moving: true, fx: -1, fy: 0, distance: 0 }, "walk.side.0", true);
  expectPose({ moving: true, fx: 1, fy: 0.2, distance: 0 }, "walk.side.0", false);
  expectPose({ moving: true, fx: 0, fy: -1, distance: 0 }, "walk.up.0", false);
  expectPose({ moving: true, fx: 0.2, fy: 1, distance: 0 }, "walk.down.0", false);
  if (pose.pose({ moving: false, facing: "down", time: 0.5 }).frame !== 3) fail("idle at 0.5s");
  if (pose.pose({ moving: false, facing: "down", time: 10, hold: true }).frame !== 0) fail("held idle moved");

  const layers = A.LayeredSprite.HERO.slice();
  if (layers.join(",") !== "kenmi.hero.base,kenmi.hero.pants,kenmi.hero.shoes,kenmi.hero.shirt,kenmi.hero.hair") {
    fail("hero layers are " + layers.join(","));
  }
  if (A.LayeredSprite.FIELD_SCALE !== 1) fail("field hero scale is not 1");
  const clipNames = [];
  ["idle", "walk"].forEach((clip) => {
    ["down", "side", "up"].forEach((dir) => {
      for (let n = 0; n < 6; n++) clipNames.push(clip + "." + dir + "." + n);
    });
  });
  const standEntries = layers.map((key, layer) => ({
    key,
    atlas: "assets/atlas/field-0.png",
    code: "wayfarer",
    anchor: [32, 39],
    frames: clipNames.map((name, n) => ({
      name,
      x: layer * 40 + n,
      y: layer,
      w: 10,
      h: 12,
      ox: 24 + layer,
      oy: 22
    }))
  }));
  const standImage = { width: 240, height: 20 };
  const standManifest = A.AssetManifest.fromData({ entries: standEntries });
  const standReg = new A.AssetRegistry(standManifest);
  standReg.noteImage("assets/atlas/field-0.png", standImage);
  const rig = new A.LayeredSprite(standReg, layers, new A.SpriteRenderer(standReg));
  function paintCtx() {
    return {
      imageSmoothingEnabled: true,
      ops: [],
      save() { this.ops.push(["save"]); },
      restore() { this.ops.push(["restore"]); },
      translate(x, y) { this.ops.push(["translate", x, y]); },
      scale(x, y) { this.ops.push(["scale", x, y]); },
      beginPath() {},
      fill() {},
      arc() { this.ops.push(["glow"]); },
      fillRect() { this.ops.push(["shard"]); },
      drawImage(...args) { this.ops.push(["draw", args]); }
    };
  }
  const stacked = paintCtx();
  if (!rig.draw(stacked, 80, 90, { name: "walk.down.0", flip: false, scale: 1 })) fail("stand-in rig did not draw");
  const layerDraws = stacked.ops.filter((op) => op[0] === "draw").map((op) => op[1]);
  if (layerDraws.length !== layers.length) fail("rig drew " + layerDraws.length + " layers");
  const downIndex = clipNames.indexOf("walk.down.0");
  for (let i = 0; i < layers.length; i++) {
    const args = layerDraws[i];
    if (args[0] !== standImage || args[1] !== i * 40 + downIndex || args[2] !== i || args[3] !== 10) {
      fail("layer " + layers[i] + " blit " + args.slice(1, 4).join(","));
    }
    if (args[5] !== 72 + i || args[6] !== 73 || args[7] !== 10 || args[8] !== 12) {
      fail("layer " + i + " feet dest " + args.slice(5).join(","));
    }
  }
  if (stacked.imageSmoothingEnabled !== true) fail("smoothing was left on");
  const mirrored = paintCtx();
  if (!rig.draw(mirrored, 80, 90, { name: "walk.side.0", flip: true, scale: 1 })) fail("left rig did not draw");
  const mirrors = mirrored.ops.filter((op) => op[0] === "scale");
  if (mirrors.length !== 5 || mirrors.some((op) => op[1] !== -1 || op[2] !== 1)) fail("left did not mirror the side row");
  const shifts = mirrored.ops.filter((op) => op[0] === "translate");
  for (let i = 0; i < shifts.length; i++) {
    if (shifts[i][1] !== 88 - i || shifts[i][2] !== 73) fail("left foot moved to " + shifts[i].slice(1).join(","));
  }
  const grown = paintCtx();
  rig.draw(grown, 0, 0, { name: "idle.down.0", scale: 2 });
  const grownDraw = grown.ops.find((op) => op[0] === "draw");
  if (!grownDraw || grownDraw[1][7] !== 20 || grownDraw[1][8] !== 24) fail("2x was not a whole-pixel scale");
  const fractional = paintCtx();
  rig.draw(fractional, 0, 0, { name: "idle.down.0", scale: 1.2 });
  const fractionalDraw = fractional.ops.find((op) => op[0] === "draw");
  if (!fractionalDraw || fractionalDraw[1][7] !== 10) fail("a fractional scale was drawn");
  const bare = paintCtx();
  const baseOnly = new A.LayeredSprite(
    new A.AssetRegistry(A.AssetManifest.fromData({ entries: [standEntries[0]] })),
    layers,
    new A.SpriteRenderer(null)
  );
  baseOnly.registry.noteImage("assets/atlas/field-0.png", standImage);
  if (baseOnly.draw(bare, 0, 0, { name: "idle.down.0", scale: 1 })) fail("a missing layer still drew");
  if (bare.ops.some((op) => op[0] === "draw")) fail("a partial doll was painted");

  for (const file of FIELD_DRAW) {
    vm.runInContext(fs.readFileSync(file, "utf8"), asset, { filename: file });
  }
  asset.Art.fieldScale = function () { return 1; };
  asset.Art.fieldCast = { wayfarer: 1 };
  asset.SF.calm = function () { return false; };
  asset.SF.assets = new A.AssetRegistry(new A.AssetManifest());
  asset.SF.spriteRenderer = new A.SpriteRenderer(asset.SF.assets);
  asset.SF._heroRig = null;
  asset.SF.heroAnimator = null;
  asset.SF.heroTravel = 0;
  asset.SF._heroTravelToken = null;
  asset.SF.anim = 0.5;
  asset.Art.spriteCalls = [];
  const quiet = {
    save() {},
    restore() {},
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    translate() {},
    scale() {},
    drawImage() {}
  };
  asset.SF.drawActor(quiet, "wayfarer", 40, 70, 0, 1, false, 1, 0);
  const idleCall = asset.Art.spriteCalls[asset.Art.spriteCalls.length - 1];
  if (!idleCall || idleCall.id !== "wayfarer" || idleCall.x !== 40 || idleCall.y !== 70 ||
      idleCall.opts.pose !== "stand" || idleCall.opts.frame !== 1 || idleCall.opts.facing !== "down" ||
      idleCall.opts.scale !== 1) {
    fail("missing atlas did not keep the code hero " + JSON.stringify(idleCall));
  }
  asset.SF.anim = 0.3;
  asset.Art.spriteCalls = [];
  asset.SF.drawActor(quiet, "wayfarer", 40, 70, -1, 0, true, 1, 0);
  const walkCall = asset.Art.spriteCalls.pop();
  if (!walkCall || walkCall.opts.pose !== "walk" || walkCall.opts.facing !== "left" ||
      walkCall.opts.frame !== 2 || walkCall.opts.scale !== 1 || walkCall.x !== 40 || walkCall.y !== 70) {
    fail("moving fallback was " + JSON.stringify(walkCall && walkCall.opts));
  }
  asset.Art.spriteCalls = [];
  asset.SF.drawActor(quiet, "maren", 3, 4, 1, 0, false, 1, 0);
  const npcCall = asset.Art.spriteCalls.pop();
  if (!npcCall || npcCall.id !== "maren" || npcCall.x !== 3 || npcCall.y !== 4) fail("an npc used the hero rig");

  asset.SF.assets.setManifest(A.AssetManifest.fromData({ entries: [standEntries[0]] }));
  asset.SF.assets.noteImage("assets/atlas/field-0.png", standImage);
  asset.SF._heroRig = null;
  asset.SF.anim = 0;
  asset.Art.spriteCalls = [];
  const partialCtx = paintCtx();
  asset.SF.drawActor(partialCtx, "wayfarer", 10, 20, 0, 1, false, 1, 0);
  if (partialCtx.ops.some((op) => op[0] === "draw")) fail("a partial hero was drawn before fallback");
  const partialCall = asset.Art.spriteCalls.pop();
  if (!partialCall || partialCall.id !== "wayfarer" || partialCall.opts.pose !== "stand" || partialCall.opts.scale !== 1) {
    fail("partial atlas did not fall back to the code hero");
  }

  asset.SF.assets.setManifest(standManifest);
  asset.SF.assets.noteImage("assets/atlas/field-0.png", standImage);
  asset.SF._heroRig = null;
  asset.SF.heroTravel = 0;
  asset.Art.spriteCalls = [];
  const live = paintCtx();
  asset.SF.drawActor(live, "wayfarer", 80, 90, 1, 0, true, 1, 0);
  if (asset.Art.spriteCalls.length) fail("a loaded hero also drew the code sprite");
  const liveDraws = live.ops.filter((op) => op[0] === "draw").map((op) => op[1]);
  if (liveDraws.length !== 5) fail("field hero drew " + liveDraws.length + " layers");
  const sideIndex = clipNames.indexOf("walk.side.0");
  for (let i = 0; i < liveDraws.length; i++) {
    if (liveDraws[i][1] !== i * 40 + sideIndex || liveDraws[i][5] !== 72 + i) {
      fail("field layer " + i + " was " + liveDraws[i].slice(1).join(","));
    }
  }
  asset.Art.spriteCalls = [];
  const leftLive = paintCtx();
  asset.SF.drawActor(leftLive, "wayfarer", 80, 90, -1, 0, true, 1, 0);
  const leftScales = leftLive.ops.filter((op) => op[0] === "scale");
  if (asset.Art.spriteCalls.length || leftScales.length !== 5 || leftScales.some((op) => op[1] !== -1)) {
    fail("the field hero did not mirror left");
  }

  const namedOnly = A.AssetManifest.fromData({
    entries: [{
      key: "kenmi.hero.hair",
      atlas: "assets/atlas/field-0.png",
      code: "wayfarer",
      anchor: [32, 39],
      frames: [0, 1, 2, 3, 4, 5].map((n) => ({ name: "idle.down." + n, x: n, y: 0, w: 4, h: 4 }))
    }]
  });
  const namedReg = new A.AssetRegistry(namedOnly);
  namedReg.noteImage("assets/atlas/field-0.png", standImage);
  const missedName = namedReg.lookup("kenmi.hero.hair", { name: "walk.up.2", index: 2 });
  if (missedName.ready || (missedName.frame && missedName.frame.name === "idle.down.2")) {
    fail("a missing walk frame was taken by list position");
  }
  const incomplete = namedReg.lookup("kenmi.hero.hair", {
    name: "idle.down.0",
    names: new A.Animator().clipFrames("walk")
  });
  if (incomplete.ready) fail("a clip missing walk frames was ready");
  const gappyHair = standEntries.map((entry) => {
    if (entry.key !== "kenmi.hero.hair") return entry;
    return {
      key: entry.key,
      atlas: entry.atlas,
      code: entry.code,
      anchor: entry.anchor,
      frames: entry.frames.filter((frame) => frame.name !== "walk.up.2")
    };
  });
  asset.SF.assets.setManifest(A.AssetManifest.fromData({ entries: gappyHair }));
  asset.SF.assets.noteImage("assets/atlas/field-0.png", standImage);
  asset.SF._heroRig = null;
  asset.SF.heroAnimator = null;
  asset.Art.spriteCalls = [];
  const gappyCtx = paintCtx();
  asset.SF.anim = 0;
  asset.SF.drawActor(gappyCtx, "wayfarer", 10, 20, 0, 1, true, 1, 0);
  if (gappyCtx.ops.some((op) => op[0] === "draw")) fail("a partial clip drew a layer");
  const gappyCall = asset.Art.spriteCalls.pop();
  if (!gappyCall || gappyCall.id !== "wayfarer" || gappyCall.opts.pose !== "walk") {
    fail("a partial clip did not fall back to the code hero");
  }
  asset.SF.assets.setManifest(standManifest);
  asset.SF.assets.noteImage("assets/atlas/field-0.png", standImage);
  asset.SF._heroRig = null;
  asset.SF.heroAnimator = null;
  asset.SF.state = { player: { x: 5, y: 6, px: 0, py: 6, fx: 1, fy: 0, dashT: 0 } };
  asset.SF.stepDt = 1 / 12;
  asset.SF.readMove = () => ({ x: 1, y: 0 });
  asset.SF.drawWayfarer(quiet, 5, 6, 1, 0, 1, false);
  const started = asset.SF.heroAnimator.walkFrame;
  if (started !== 0) fail("the field walk started on frame " + started);
  asset.SF.drawWayfarer(quiet, 99, 99, -1, 0, 0.4, false);
  if (asset.SF.heroAnimator.walkFrame !== 0 || asset.SF.heroAnimator.walking !== true) {
    fail("a ghost moved the walk clock");
  }
  asset.SF.state.player.px = 0;
  asset.SF.drawWayfarer(quiet, 5, 6, 1, 0, 1, false);
  if (asset.SF.heroAnimator.walkFrame !== 1) fail("12 Hz did not step one cell, frame " + asset.SF.heroAnimator.walkFrame);
  const handTable = JSON.parse(fs.readFileSync("js/assets/hand-table.json", "utf8"));
  const crystal = new A.HandCrystal();
  ["idle", "walk"].forEach((clip) => {
    for (let frame = 0; frame < 6; frame++) {
      const down = crystal.place({ clip: clip, dir: "down", facing: "down", flip: false, frame: frame });
      const downCell = handTable[clip].down[frame];
      if (!down || down.behind || down.x !== downCell[0] || down.y !== downCell[1]) {
        fail(clip + " down " + frame + " crystal was " + JSON.stringify(down));
      }
      const right = crystal.place({ clip: clip, dir: "side", facing: "right", flip: false, frame: frame });
      const front = handTable[clip].side_front[frame];
      if (!right || right.behind || right.x !== front[0] || right.y !== front[1]) {
        fail(clip + " side front " + frame + " crystal was " + JSON.stringify(right));
      }
      const left = crystal.place({ clip: clip, dir: "side", facing: "left", flip: true, frame: frame });
      const back = handTable[clip].side_back[frame];
      if (!left || !left.behind || left.x !== -back[0] || left.y !== back[1]) {
        fail(clip + " side back " + frame + " crystal was " + JSON.stringify(left));
      }
      const up = crystal.place({ clip: clip, dir: "up", facing: "up", flip: false, frame: frame });
      const upCell = handTable[clip].up[frame];
      if (!up || !up.behind || up.x !== upCell[0] || up.y !== upCell[1]) {
        fail(clip + " up " + frame + " crystal was " + JSON.stringify(up));
      }
    }
  });
  if (A.HandCrystal.PALM_DROP !== 1) fail("the shard is not one pixel under the sleeve");
  asset.SF._heroTick = false;
  const frontCtx = paintCtx();
  if (asset.SF.drawFieldHero(frontCtx, 40, 70, { facing: "down" }, false, true) !== true) {
    fail("the front crystal had no doll");
  }
  const frontOps = frontCtx.ops.map((op) => op[0]);
  if (frontOps.indexOf("draw") < 0 || frontOps.indexOf("shard") < frontOps.indexOf("draw")) {
    fail("the down crystal was not painted after the body");
  }
  const backCtx = paintCtx();
  if (asset.SF.drawFieldHero(backCtx, 40, 70, { facing: "left" }, false, true) !== true) {
    fail("the back crystal had no doll");
  }
  const backOps = backCtx.ops.map((op) => op[0]);
  if (backOps.indexOf("glow") < 0 || backOps.indexOf("glow") > backOps.indexOf("draw") || backOps.indexOf("shard") >= 0) {
    fail("the left crystal was not a glow behind the body");
  }

  if (SF.fresh().player.r !== 12) fail("hero collision radius changed");
  if (!drawJs.includes("SF.drawShadow(ctx, p.x, p.y,")) fail("hero shadow left the feet");
  if (!drawJs.includes("kenmi ? 7 : 11")) fail("the foot ring does not follow the sprite");
  if (!drawJs.includes("ringR * 0.45")) fail("the foot ring lost its shape");
  if (!drawJs.includes("ctx.fillText(n.name, nx, ny - 34)")) fail("name tag moved");
  if (!drawJs.includes("SF.GUIDE_HEAD = 60")) fail("quest diamond moved");
  const battleDraw = readSources(BATTLE_DRAW);
  if (battleDraw.includes("LayeredSprite")) fail("battle draws the field rig");
  if (battleDraw.includes("before[a.id]")) fail("battle UI still diffs HP");

  const missingManifest = await A.AssetManifest.load("assets/atlas/manifest.json", () => null);
  if (missingManifest.keys().length) fail("a missing manifest was not empty");
  const thrownManifest = await A.AssetManifest.load("assets/atlas/manifest.json", () => {
    throw new Error("gone");
  });
  if (thrownManifest.keys().length) fail("a thrown manifest read escaped");
  const badManifest = await A.AssetManifest.load("assets/atlas/manifest.json", () => Promise.reject(new Error("nope")));
  if (badManifest.keys().length) fail("a rejected manifest read escaped");

  asset.fetch = () => Promise.reject(new Error("offline"));
  if (await A.AssetLoader.json("assets/atlas/manifest.json", 200) !== null) fail("a failed json load rejected");
  asset.fetch = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ entries: [{ key: "x" }] }) });
  if (await A.AssetLoader.json("assets/atlas/manifest.json", 200) !== null) fail("a 404 was treated as a manifest");
  asset.fetch = () => new Promise(() => {});
  if (await A.AssetLoader.json("assets/atlas/manifest.json", 30) !== null) fail("a hung json load did not time out");

  function FakeImage() {}
  FakeImage.prototype = {
    set src(url) {
      const img = this;
      Promise.resolve().then(() => {
        if (String(url).indexOf("missing") >= 0) {
          if (img.onerror) img.onerror();
        } else if (img.onload) {
          img.naturalWidth = 8;
          img.naturalHeight = 8;
          img.onload();
        }
      });
    }
  };
  asset.Image = FakeImage;
  const images = await A.AssetLoader.images(["assets/atlas/field.png", "assets/atlas/missing.png"], 200);
  if (!images["assets/atlas/field.png"] || images["assets/atlas/missing.png"]) {
    fail("image batch did not keep the good file and drop the bad one");
  }
  function HungImage() {}
  HungImage.prototype = { set src(_) {} };
  asset.Image = HungImage;
  if (await A.AssetLoader.image("assets/atlas/field.png", 30) !== null) fail("a hung image load did not time out");

  console.log("asset checks ok");
  await runAtlasChecks();
}

async function runAtlasChecks() {
  const { PNG } = await import("pngjs");
  const { ConfigReader } = await import("./atlas/config-reader.js");
  const { FrameExtractor } = await import("./atlas/frame-extractor.js");
  const { Packer } = await import("./atlas/packer.js");
  const manifestVm = { console, setTimeout, clearTimeout, Promise };
  manifestVm.window = manifestVm;
  vm.createContext(manifestVm);
  vm.runInContext(fs.readFileSync("js/assets/manifest.js", "utf8"), manifestVm, { filename: "js/assets/manifest.js" });
  const Manifest = manifestVm.SF.AssetManifest;
  const atlasSrc = fs.readdirSync("tools/atlas").filter((name) => name.endsWith(".js")).map((name) => {
    return fs.readFileSync(path.join("tools/atlas", name), "utf8");
  }).join("\n");
  if (/\bfetch\s*\(|\bhttps?:\/\//.test(atlasSrc)) fail("atlas tools make a network call");
  for (const name of ["config-reader.js", "frame-extractor.js", "packer.js", "atlas-writer.js", "cli.js"]) {
    if (!fs.existsSync(path.join("tools/atlas", name))) fail("missing atlas module " + name);
  }

  const declared = JSON.parse(fs.readFileSync("art/atlas.config.json", "utf8"));
  const gameFiles = [];
  function walkJs(dir) {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (fs.statSync(file).isDirectory()) walkJs(file);
      else if (name.endsWith(".js")) gameFiles.push(file);
    }
  }
  walkJs("js");
  const rigText = fs.readFileSync("js/assets/rig.js", "utf8");
  let layerAt = -1;
  for (const part of ["base", "pants", "shoes", "shirt", "hair"]) {
    const at = rigText.indexOf("kenmi.hero." + part);
    if (at < 0 || at < layerAt) fail("hero layers are out of order in the rig");
    layerAt = at;
  }
  if (!declared.entries || declared.entries.length < 2) fail("atlas config needs more than one sheet");
  const packPaths = {
    "kenmi.hero.base": "vendor/kenmi/Cute_Fantasy/Player/Player_Base/Player_Base_animations.png",
    "kenmi.hero.hair": "vendor/kenmi/Cute_Fantasy/Player/Head/Hair_1/Hair_1_Brown.png",
    "kenmi.hero.shirt": "vendor/kenmi/Cute_Fantasy/Player/Chest/Royal_Shirt/Royal_Shirt_1_Blue.png",
    "kenmi.hero.pants": "vendor/kenmi/Cute_Fantasy/Player/Legs/OG_Pants/Pants_1_Brown.png",
    "kenmi.hero.shoes": "vendor/kenmi/Cute_Fantasy/Player/Feet/Shoes_1_Brown.png"
  };
  function localArt(packPath) {
    return packPath === "art/fx-tiles.png";
  }
  function wellFormedPackPath(packPath) {
    if (localArt(packPath)) return fs.existsSync(packPath);
    if (typeof packPath !== "string" || !packPath.endsWith(".png")) return false;
    if (packPath.startsWith("/") || packPath.includes("\\") || packPath.includes("\0")) return false;
    const parts = packPath.split("/");
    if (parts.length < 4 || parts[0] !== "vendor" || parts[1] !== "kenmi") return false;
    if (!parts[2] || parts[2] === "Cute_Fantasy_Free") return false;
    if (parts.some((part) => !part || part === "." || part === "..")) return false;
    return true;
  }
  const packs = new Set();
  let heroCount = 0;
  for (const entry of declared.entries) {
    if (!wellFormedPackPath(entry.path)) fail("pack path is not well-formed: " + entry.path);
    if (entry.path.includes("Cute_Fantasy_Free") || entry.path.includes("volcano-dim")) {
      fail("the pack path is not allowed: " + entry.path);
    }
    if (!localArt(entry.path)) packs.add(entry.path.split("/")[2]);
    if (entry.key && entry.key.startsWith("kenmi.hero.")) {
      heroCount += 1;
      if (!rigText.includes(entry.key)) fail("the field rig does not draw " + entry.key);
      for (const file of gameFiles) {
        if (file === "js/assets/rig.js") continue;
        if (fs.readFileSync(file, "utf8").includes(entry.key)) fail(file + " references " + entry.key);
      }
      if (packPaths[entry.key] !== entry.path) fail("pack path for " + entry.key + " is " + entry.path);
      if (!entry.anchor || entry.anchor[0] !== 32 || entry.anchor[1] !== 39) fail(entry.key + " foot anchor is not the measured foot line");
      const clips = entry.grid && entry.grid.clips || [];
      const names = clips.map((clip) => clip.name).sort().join(",");
      if (names !== "idle.down,idle.side,idle.up,walk.down,walk.side,walk.up") {
        fail(entry.key + " is not idle and walk in three directions");
      }
    } else if ((entry.key && entry.key.startsWith("kenmi.tile.")) || entry.key === "ground.fx") {
      if (entry.anchor) fail(entry.key + " is a ground tile and should not use a foot anchor");
      if (!entry.rects || !entry.rects.length) fail(entry.key + " has no rects");
      for (const rect of entry.rects) {
        if (!rect || !rect.name || rect.w !== 16 || rect.h !== 16 || (rect.x % 16) || (rect.y % 16)) {
          fail(entry.key + " frame is not a 16px cell");
        }
      }
      if (entry.key === "kenmi.tile.volcanoDim" && entry.dim !== 0.6) fail("low ash dim factor is " + entry.dim);
    } else if (entry.key && entry.key.startsWith("kenmi.prop.")) {
      if (!entry.anchor || entry.anchor.length < 2) fail(entry.key + " has no foot anchor");
      if (!entry.rects || !entry.rects.length) fail(entry.key + " has no rects");
      for (const rect of entry.rects) {
        if (!rect || !rect.name || !(rect.w > 0) || !(rect.h > 0)) fail(entry.key + " frame is empty");
      }
    } else {
      fail("packed key is not a hero, prop, or ground tile: " + entry.key);
    }
  }
  if (heroCount !== 5) fail("hero sheets changed");
  const { groundEntries } = await import("./ehmap/ground-frames.mjs");
  const mapDoc = JSON.parse(fs.readFileSync("js/content/maps/emberhold.tmj", "utf8"));
  const generated = groundEntries(mapDoc);
  const declaredGround = declared.entries.filter((entry) => entry.key.startsWith("kenmi.tile.") || entry.key === "ground.fx");
  if (JSON.stringify(generated) !== JSON.stringify(declaredGround)) {
    fail("atlas ground frames are not the cells the tile map uses");
  }
  const reader = new ConfigReader(declared);
  const planned = reader.frames();
  if (![...packs].includes("Cute_Fantasy")) fail("hero frames are not from Cute_Fantasy");
  const heroPlanned = planned.filter((frame) => frame.key.startsWith("kenmi.hero."));
  if (heroPlanned.length !== heroCount * 36) fail("hero clip did not expand to 36 frames");
  const dimmed = planned.filter((frame) => frame.key === "kenmi.tile.volcanoDim");
  if (!dimmed.length || dimmed.some((frame) => frame.dim !== 0.6)) fail("dimmed volcano frames were not marked");
  const dimFile = path.join(os.tmpdir(), "shardfall-dim-" + process.pid + ".png");
  const dimPng = new PNG({ width: 1, height: 1 });
  dimPng.data[0] = 200;
  dimPng.data[1] = 100;
  dimPng.data[2] = 50;
  dimPng.data[3] = 255;
  fs.writeFileSync(dimFile, PNG.sync.write(dimPng));
  const dimCut = new FrameExtractor(0, 0).cut(dimFile, { name: "a", x: 0, y: 0, w: 1, h: 1, dim: 0.6 });
  if (dimCut.data[0] !== 120 || dimCut.data[1] !== 60 || dimCut.data[2] !== 30 || dimCut.data[3] !== 255) {
    fail("dim transform wrote " + [dimCut.data[0], dimCut.data[1], dimCut.data[2], dimCut.data[3]].join(","));
  }
  fs.unlinkSync(dimFile);
  const packer = new Packer({
    padding: reader.padding,
    maxSize: reader.maxSize,
    shuffle: true,
    seed: reader.seed
  });
  const plannedPages = packer.pack(planned.map((frame) => ({
    key: frame.key,
    file: frame.file,
    w: frame.w + reader.extrude * 2,
    h: frame.h + reader.extrude * 2
  })));
  if (plannedPages.reduce((n, page) => n + page.placements.length, 0) !== planned.length) {
    fail("a declared hero frame was dropped");
  }
  if (!plannedPages.some((page) => new Set(page.placements.map((p) => p.frame.file)).size > 1)) {
    fail("atlas pages did not mix source sheets");
  }
  let badPathThrew = false;
  try {
    new ConfigReader({ entries: [{ key: "x", path: "vendor/kenmi/Cute_Fantasy/../secret.png", rects: [{ name: "a", x: 0, y: 0, w: 1, h: 1 }] }] }).frames();
  } catch (err) {
    badPathThrew = /not well-formed/.test(err.message);
  }
  if (!badPathThrew) fail("a path with .. was accepted");
  const straight = new Packer({ padding: 1, maxSize: 64, shuffle: false, seed: 1 });
  const mixedUp = new Packer({ padding: 1, maxSize: 64, shuffle: true, seed: 1 });
  const tiles = [0, 1, 2].map((n) => ({ key: "k" + n, w: 4, h: 4, n }));
  const a = straight.pack(tiles)[0].placements.map((p) => p.frame.n + "@" + p.x);
  const b = mixedUp.pack(tiles)[0].placements.map((p) => p.frame.n + "@" + p.x);
  if (a.join(",") === b.join(",")) fail("shuffle did not move frames");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shardfall-atlas-"));
  const packA = path.join(dir, "pack-a");
  const packB = path.join(dir, "pack-b");
  fs.mkdirSync(packA, { recursive: true });
  fs.mkdirSync(packB, { recursive: true });
  function paint(file, width, height, fill) {
    const png = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const rgba = fill(x, y);
        png.data[i] = rgba[0];
        png.data[i + 1] = rgba[1];
        png.data[i + 2] = rgba[2];
        png.data[i + 3] = rgba[3];
      }
    }
    fs.writeFileSync(file, PNG.sync.write(png));
  }
  paint(path.join(packA, "sheet.png"), 8, 4, (x, y) => [20 + x * 20, y * 40, 10, 255]);
  paint(path.join(packB, "sheet.png"), 4, 4, () => [0, 80, 200, 255]);
  const cfg = {
    atlas: "field",
    maxSize: 64,
    padding: 1,
    extrude: 1,
    shuffle: true,
    seed: 3,
    entries: [
      {
        key: "kenmi.hero.base",
        path: "pack-a/sheet.png",
        code: "wayfarer",
        anchor: [1, 3],
        rects: [{ name: "idle.down.0", x: 1, y: 1, w: 2, h: 2 }]
      },
      {
        key: "kenmi.hero.hair",
        path: "pack-b/sheet.png",
        code: "wayfarer",
        anchor: [1, 3],
        grid: { cell: 2, clips: [{ name: "walk.side", row: 0, count: 2 }] }
      }
    ]
  };
  const cfgFile = path.join(dir, "atlas.config.json");
  const outDir = path.join(dir, "out");
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const missing = spawnSync(process.execPath, [
    "tools/atlas/cli.js", "--config", cfgFile, "--assets", path.join(dir, "nope"), "--out", outDir
  ], { encoding: "utf8" });
  if (missing.status === 0) fail("the packer succeeded without an assets dir");
  const packed = spawnSync(process.execPath, [
    "tools/atlas/cli.js", "--config", cfgFile, "--assets", dir, "--out", outDir
  ], { encoding: "utf8" });
  if (packed.status !== 0) fail("packer failed: " + (packed.stderr || packed.stdout));
  const names = fs.readdirSync(outDir).sort();
  if (names.some((name) => name !== "manifest.json" && !/^field-\d+\.png$/.test(name))) {
    fail("atlas output was not just pngs and a manifest: " + names.join(","));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  const loaded = Manifest.fromData(manifest);
  if (loaded.keys().sort().join(",") !== "kenmi.hero.base,kenmi.hero.hair") fail("manifest keys");
  const hair = loaded.get("kenmi.hero.hair");
  const base = loaded.get("kenmi.hero.base");
  if (!hair || hair.frames.length !== 2 || hair.frames[0].name !== "walk.side.0" || hair.frames[0].w !== 2) {
    fail("grid frames were not written for the manifest");
  }
  if (!base || base.code !== "wayfarer" || !base.anchor || base.anchor.y !== 3 || base.frames[0].name !== "idle.down.0") {
    fail("rect frame was not written for the manifest");
  }
  if (base.frames[0].ox !== 0 || base.frames[0].oy !== 0 || base.frames[0].w !== 2) {
    fail("a full opaque cell was trimmed");
  }
  if (base.atlas !== hair.atlas) fail("frames from two packs did not share an atlas");
  const atlasPng = PNG.sync.read(fs.readFileSync(path.join(outDir, path.basename(base.atlas))));
  const srcA = PNG.sync.read(fs.readFileSync(path.join(packA, "sheet.png")));
  const srcB = PNG.sync.read(fs.readFileSync(path.join(packB, "sheet.png")));
  if (atlasPng.data.equals(srcA.data) || atlasPng.data.equals(srcB.data)) fail("a raw pack sheet was written");
  if (atlasPng.width === srcA.width && atlasPng.height === srcA.height) fail("atlas kept a source sheet's size");
  const frame = base.frames[0];
  const sample = (png, x, y) => {
    const i = (y * png.width + x) * 4;
    return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
  };
  const got = sample(atlasPng, frame.x, frame.y);
  const want = sample(srcA, 1, 1);
  if (got.join(",") !== want.join(",")) fail("packed pixel was " + got.join(",") + " not " + want.join(","));
  const edge = sample(atlasPng, frame.x - 1, frame.y);
  if (edge.join(",") !== want.join(",")) fail("extruded edge did not copy the frame");
  if (sample(atlasPng, 0, 0)[3] !== 0) fail("padding pixel was not empty");
  const extractor = new FrameExtractor(1);
  const cut = extractor.cut(path.join(packA, "sheet.png"), { name: "idle.down.0", x: 1, y: 1, w: 2, h: 2 });
  if (cut.w !== 4 || cut.h !== 4) fail("extrusion did not grow the frame");
  if (cut.data[((1 * cut.w) + 1) * 4] !== srcA.data[(1 * srcA.width + 1) * 4]) fail("inner pixel changed");

  paint(path.join(dir, "sparse.png"), 8, 8, () => [0, 0, 0, 0]);
  const sparse = PNG.sync.read(fs.readFileSync(path.join(dir, "sparse.png")));
  for (let y = 4; y <= 5; y++) {
    for (let x = 3; x <= 4; x++) {
      const i = (y * 8 + x) * 4;
      sparse.data[i] = 200;
      sparse.data[i + 1] = 10;
      sparse.data[i + 2] = 10;
      sparse.data[i + 3] = 255;
    }
  }
  fs.writeFileSync(path.join(dir, "sparse.png"), PNG.sync.write(sparse));
  const trimCfg = {
    atlas: "field",
    maxSize: 64,
    padding: 1,
    extrude: 1,
    shuffle: false,
    entries: [{
      key: "kenmi.hero.base",
      path: "sparse.png",
      code: "wayfarer",
      anchor: [4, 5],
      rects: [{ name: "idle.down.0", x: 0, y: 0, w: 8, h: 8 }]
    }]
  };
  const trimCfgFile = path.join(dir, "trim.config.json");
  const trimOut = path.join(dir, "trim-out");
  fs.writeFileSync(trimCfgFile, JSON.stringify(trimCfg));
  const trimmed = spawnSync(process.execPath, [
    "tools/atlas/cli.js", "--config", trimCfgFile, "--assets", dir, "--out", trimOut, "--no-shuffle"
  ], { encoding: "utf8" });
  if (trimmed.status !== 0) fail("trim pack failed: " + (trimmed.stderr || trimmed.stdout));
  const trimManifest = JSON.parse(fs.readFileSync(path.join(trimOut, "manifest.json"), "utf8"));
  const trimLoaded = Manifest.fromData(trimManifest);
  const trimFrame = trimLoaded.get("kenmi.hero.base").frames[0];
  if (trimFrame.ox !== 2 || trimFrame.oy !== 3 || trimFrame.w !== 4 || trimFrame.h !== 4) {
    fail("trimmed frame was " + JSON.stringify(trimFrame));
  }
  if (trimFrame.w * trimFrame.h >= 8 * 8) fail("trim left the empty cell");
  const trimPng = PNG.sync.read(fs.readFileSync(path.join(trimOut, "field-0.png")));
  const blob = sample(trimPng, trimFrame.x + 1, trimFrame.y + 1);
  if (blob.join(",") !== "200,10,10,255") fail("trimmed pixel moved");
  const foot = extractor.footLine(path.join(dir, "sparse.png"), [{ x: 0, y: 0, w: 8, h: 8 }]);
  if (foot[0] !== 4 || foot[1] !== 5) fail("foot line measured " + foot.join(","));

  const drawVm = { console, setTimeout, clearTimeout, Promise };
  drawVm.window = drawVm;
  vm.createContext(drawVm);
  vm.runInContext(fs.readFileSync("js/assets/renderer.js", "utf8"), drawVm, { filename: "js/assets/renderer.js" });
  const draws = [];
  const trimRenderer = new drawVm.SF.SpriteRenderer(null);
  trimRenderer.drawFrame({
    imageSmoothingEnabled: false,
    drawImage(...args) { draws.push(args); }
  }, {
    image: { width: 4, height: 4 },
    anchor: { x: 4, y: 5 },
    frame: trimFrame,
    flip: false
  }, 100, 80, { scale: 1 });
  if (!draws.length || draws[0][5] !== 100 - (4 - trimFrame.ox) || draws[0][6] !== 80 - (5 - trimFrame.oy)) {
    fail("trimmed anchor was not offset, dest " + (draws[0] && draws[0].slice(5, 7).join(",")));
  }

  function blankSheet(width, height) {
    const png = new PNG({ width, height });
    png.data.fill(0);
    return png;
  }
  function putPixel(png, x, y, rgba) {
    const i = (y * png.width + x) * 4;
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  const cellW = 16;
  const cellH = 14;
  const mirrorFoot = [6, 11];
  const bodyPx = [[2, 8], [3, 8], [4, 8], [3, 9], [4, 9], [5, 9], [4, 10], [5, 10]];
  const hairPx = [[4, 2], [5, 2], [6, 2], [5, 3], [6, 3], [7, 3]];
  const bodySheet = blankSheet(cellW, cellH);
  const hairSheet = blankSheet(cellW, cellH);
  bodyPx.forEach(([x, y]) => putPixel(bodySheet, x, y, [20, 70, 210, 255]));
  hairPx.forEach(([x, y]) => putPixel(hairSheet, x, y, [120, 60, 30, 255]));
  fs.writeFileSync(path.join(dir, "body.png"), PNG.sync.write(bodySheet));
  fs.writeFileSync(path.join(dir, "hair.png"), PNG.sync.write(hairSheet));
  const mirrorCfg = {
    atlas: "field",
    maxSize: 64,
    padding: 1,
    extrude: 1,
    shuffle: false,
    entries: [
      {
        key: "kenmi.hero.base",
        path: "body.png",
        code: "wayfarer",
        anchor: mirrorFoot,
        rects: [{ name: "idle.side.0", x: 0, y: 0, w: cellW, h: cellH }]
      },
      {
        key: "kenmi.hero.hair",
        path: "hair.png",
        code: "wayfarer",
        anchor: mirrorFoot,
        rects: [{ name: "idle.side.0", x: 0, y: 0, w: cellW, h: cellH }]
      }
    ]
  };
  const mirrorOut = path.join(dir, "mirror-out");
  fs.writeFileSync(path.join(dir, "mirror.config.json"), JSON.stringify(mirrorCfg));
  const mirrored = spawnSync(process.execPath, [
    "tools/atlas/cli.js", "--config", path.join(dir, "mirror.config.json"),
    "--assets", dir, "--out", mirrorOut, "--no-shuffle"
  ], { encoding: "utf8" });
  if (mirrored.status !== 0) fail("mirror pack failed: " + (mirrored.stderr || mirrored.stdout));
  const mirrorManifest = Manifest.fromData(JSON.parse(fs.readFileSync(path.join(mirrorOut, "manifest.json"), "utf8")));
  const atlasImages = {};
  for (const name of fs.readdirSync(mirrorOut)) {
    if (name.endsWith(".png")) atlasImages[name] = PNG.sync.read(fs.readFileSync(path.join(mirrorOut, name)));
  }
  function softwareCtx(width, height) {
    const data = Buffer.alloc(width * height * 4, 0);
    const stack = [];
    let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    function multiply(n) {
      m = {
        a: m.a * n.a + m.c * n.b,
        b: m.b * n.a + m.d * n.b,
        c: m.a * n.c + m.c * n.d,
        d: m.b * n.c + m.d * n.d,
        e: m.a * n.e + m.c * n.f + m.e,
        f: m.b * n.e + m.d * n.f + m.f
      };
    }
    return {
      data,
      width,
      height,
      imageSmoothingEnabled: false,
      save() { stack.push({ a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }); },
      restore() { m = stack.pop(); },
      translate(x, y) { multiply({ a: 1, b: 0, c: 0, d: 1, e: x, f: y }); },
      scale(x, y) { multiply({ a: x, b: 0, c: 0, d: y, e: 0, f: 0 }); },
      getTransform() { return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }; },
      setTransform(a, b, c, d, e, f) { m = { a, b, c, d, e, f }; },
      drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
        for (let j = 0; j < sh; j++) {
          for (let i = 0; i < sw; i++) {
            const si = ((sy + j) * img.width + (sx + i)) * 4;
            if (img.data[si + 3] === 0) continue;
            const x0 = dx + (i * dw) / sw;
            const y0 = dy + (j * dh) / sh;
            const x1 = dx + ((i + 1) * dw) / sw;
            const y1 = dy + ((j + 1) * dh) / sh;
            const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
            let minX = Infinity;
            let minY = Infinity;
            for (let p = 0; p < pts.length; p++) {
              const sx2 = m.a * pts[p][0] + m.c * pts[p][1] + m.e;
              const sy2 = m.b * pts[p][0] + m.d * pts[p][1] + m.f;
              if (sx2 < minX) minX = sx2;
              if (sy2 < minY) minY = sy2;
            }
            const px = Math.floor(minX + 1e-6);
            const py = Math.floor(minY + 1e-6);
            if (px < 0 || py < 0 || px >= width || py >= height) continue;
            const di = (py * width + px) * 4;
            data[di] = img.data[si];
            data[di + 1] = img.data[si + 1];
            data[di + 2] = img.data[si + 2];
            data[di + 3] = img.data[si + 3];
          }
        }
      }
    };
  }
  const mirrorView = 48;
  const feetX = 24;
  const feetY = 28;
  const flipped = softwareCtx(mirrorView, mirrorView);
  const mirrorRenderer = new drawVm.SF.SpriteRenderer(null);
  for (const key of ["kenmi.hero.base", "kenmi.hero.hair"]) {
    const entry = mirrorManifest.get(key);
    const image = atlasImages[path.basename(entry.atlas)];
    mirrorRenderer.drawFrame(flipped, {
      image,
      anchor: entry.anchor,
      frame: entry.frames[0],
      flip: true
    }, feetX, feetY, { scale: 1 });
  }
  const expectMirror = Buffer.alloc(mirrorView * mirrorView * 4, 0);
  function plotMirror(sheet) {
    for (let cy = 0; cy < sheet.height; cy++) {
      for (let cx = 0; cx < sheet.width; cx++) {
        const si = (cy * sheet.width + cx) * 4;
        if (sheet.data[si + 3] === 0) continue;
        const wx = feetX + (mirrorFoot[0] - cx) - 1;
        const wy = feetY - mirrorFoot[1] + cy;
        if (wx < 0 || wy < 0 || wx >= mirrorView || wy >= mirrorView) fail("mirror pixel fell outside the test");
        const di = (wy * mirrorView + wx) * 4;
        expectMirror[di] = sheet.data[si];
        expectMirror[di + 1] = sheet.data[si + 1];
        expectMirror[di + 2] = sheet.data[si + 2];
        expectMirror[di + 3] = sheet.data[si + 3];
      }
    }
  }
  plotMirror(bodySheet);
  plotMirror(hairSheet);
  let mirrorMiss = 0;
  for (let i = 0; i < expectMirror.length; i += 4) {
    if (flipped.data[i] !== expectMirror[i] || flipped.data[i + 1] !== expectMirror[i + 1] || flipped.data[i + 2] !== expectMirror[i + 2] || flipped.data[i + 3] !== expectMirror[i + 3]) {
      mirrorMiss += 1;
    }
  }
  if (mirrorMiss) fail("flipped trimmed layers were not a mirror of the source (" + mirrorMiss + " pixels)");

  if (process.env.ASSETS_DIR) {
    const assetsDir = process.env.ASSETS_DIR;
    if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) {
      fail("ASSETS_DIR is set but missing: " + assetsDir);
    }
    const live = new FrameExtractor(0, 0);
    const byFile = new Map();
    for (const frame of planned) {
      const abs = frame.file.startsWith("art/") ? path.resolve(frame.file) : path.resolve(assetsDir, frame.file);
      if (!fs.existsSync(abs)) fail("missing pack file " + frame.file);
      if (!byFile.has(frame.file)) byFile.set(frame.file, []);
      byFile.get(frame.file).push(frame);
    }
    for (const [rel, frames] of byFile) {
      const abs = rel.startsWith("art/") ? path.resolve(rel) : path.resolve(assetsDir, rel);
      let opaque = 0;
      for (const frame of frames) {
        const piece = live.cut(abs, frame);
        if (!piece.empty) opaque += 1;
      }
      if (!opaque) fail(rel + " yielded no opaque frame");
    }
    const baseRel = packPaths["kenmi.hero.base"];
    const down = planned.filter((frame) => frame.key === "kenmi.hero.base" && frame.name.startsWith("idle.down."));
    const measured = live.footLine(path.resolve(assetsDir, baseRel), down);
    const declaredFoot = declared.entries.find((entry) => entry.key === "kenmi.hero.base").anchor;
    if (Math.abs(measured[0] - declaredFoot[0]) > 2 || Math.abs(measured[1] - declaredFoot[1]) > 2) {
      fail("foot line measured " + measured.join(",") + " but the config anchor is " + declaredFoot.join(","));
    }
    console.log("atlas files ok, foot " + measured.join(","));
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log("atlas checks ok");
}

function runKenmiProps(G, map, occupied) {
  const propFiles = [
    "js/props/catalog.js",
    "js/props/registry.js",
    "js/props/footprint.js",
    "js/props/grid.js",
    "js/props/renderer.js",
    "js/props/decorlayer.js"
  ];
  for (const file of propFiles) {
    if (!fs.existsSync(file)) fail("missing " + file);
    if (!html.includes('src="' + file + '"')) fail("page omits " + file);
    if (!sw.includes('"' + file + '"')) fail("precache omits " + file);
  }
  if (!sw.includes('"js/content/props/emberhold-dense.json"')) fail("precache omits the decor layout");
  const layout = JSON.parse(fs.readFileSync("js/content/props/emberhold-dense.json", "utf8"));
  if (!layout.props || layout.props.length !== 1022) fail("layout file does not hold 1022 props");
  const config = JSON.parse(fs.readFileSync("art/atlas.config.json", "utf8"));
  const byKey = new Map(config.entries.map((entry) => [entry.key, entry]));

  function land(x, y, fx, fy, plus) {
    const len = Math.hypot(fx, fy) || 1;
    occupied.player.shardstep = !!plus;
    occupied.flags.shardstep = !!plus;
    occupied.upgrades = {};
    occupied.player.x = x;
    occupied.player.y = y;
    occupied.player.px = x;
    occupied.player.py = y;
    occupied.player.safeX = x;
    occupied.player.safeY = y;
    occupied.player.fx = fx / len;
    occupied.player.fy = fy / len;
    occupied.player.dashCd = 0;
    occupied.player.dashT = 0;
    occupied.player.hp = 40;
    occupied.player.maxHp = 40;
    occupied.player.iFrames = 0;
    occupied.player.fall = 0;
    occupied.player.grappleT = 0;
    occupied.player.hx = 0;
    occupied.player.hy = 0;
    occupied.player.dashHit = null;
    occupied.player.dashGone = 0;
    occupied.ghosts = [];
    occupied.particles = [];
    if (!G.walkable(x, y)) return "blocked";
    if (!G.startDash(occupied.player)) return "nostart";
    let n = 0;
    while (occupied.player.dashT > 0 && n < 40) {
      G.updatePlayer(1 / 60);
      n += 1;
    }
    return occupied.player.x.toFixed(2) + "," + occupied.player.y.toFixed(2);
  }

  function cinderAim() {
    const y = 360;
    let edge = -1;
    for (let x = 1760; x < 2200; x += 1) {
      if (G.walkable(x, y)) edge = x;
      else if (edge > 0) break;
    }
    if (edge < 0) fail("Cinderstep shore was not walkable");
    return [edge - 4, y, 1, 0, false];
  }

  const hookPost = (G.HOOKS || []).find((hook) => hook.id === "hook-ledge");
  if (!hookPost) fail("hook post missing before the prop pass");
  const aimX = hookPost.x - 1989;
  const aimY = hookPost.y - 656;
  const rows = [
    ["hook", 1989, 656, aimX, aimY, true],
    ["cinder", ...cinderAim()],
    ["shardstep", 1832, 553, 1, 0, true]
  ];
  const beforeDash = rows.map((row) => land(row[1], row[2], row[3], row[4], row[5]));
  beforeDash.forEach((spot, i) => {
    if (spot === "blocked" || spot === "nostart") fail(rows[i][0] + " dash did not start before decor (" + spot + ")");
  });

  const kept = G.PROPS.filter((prop) => !prop.dense).map((prop) => ({
    kind: prop.kind, x: prop.x, y: prop.y, block: prop.block || 0
  }));

  for (const file of [
    "js/art/core.js",
    "js/art/props.js",
    "js/art/world.js",
    "js/art/buildings.js"
  ].concat(FIELD_DRAW, propFiles)) {
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  }
  const Art = context.Art;
  const artCalls = [];
  Art.sprite = function (ctx, id, x, y, opts) {
    artCalls.push({ id, x, y, opts: opts || null });
    return true;
  };
  if (typeof G.installPropArt === "function") G.installPropArt();
  const layer = G.DecorLayer.fromData("emberhold", G.PROP_ISLANDS.emberhold, layout);
  if (!layer.apply()) fail("decor layer did not apply");

  const cat = context.SF.PROP_ROWS || [];
  if (cat.length < 70) fail("prop catalog is short");
  for (const row of cat) {
    const key = "kenmi.prop." + row.id;
    const entry = byKey.get(key);
    if (!entry) fail("atlas missing " + key);
    if (entry.path !== row.file) fail(key + " sheet drifted");
    if (entry.anchor[0] !== row.anchor[0] || entry.anchor[1] !== row.anchor[1]) fail(key + " anchor drifted");
    const frames = row.frames || 1;
    const step = row.dx || row.rect[2];
    if (entry.rects.length !== frames) fail(key + " frame count drifted");
    if (entry.rects[0].x !== row.rect[0] || entry.rects[0].y !== row.rect[1] || entry.rects[0].w !== row.rect[2] || entry.rects[0].h !== row.rect[3]) {
      fail(key + " rect drifted");
    }
    if (frames > 1 && entry.rects[1].x !== row.rect[0] + step) fail(key + " frame step drifted");
  }

  const after = G.PROPS.filter((prop) => !prop.dense);
  if (after.length !== kept.length) fail("existing prop count changed");
  for (let i = 0; i < kept.length; i++) {
    if (after[i].kind !== kept[i].kind || after[i].x !== kept[i].x || after[i].y !== kept[i].y || (after[i].block || 0) !== kept[i].block) {
      fail("existing prop moved " + kept[i].kind + " " + kept[i].x + "," + kept[i].y);
    }
  }
  const dense = G.PROPS.filter((prop) => prop.dense);
  if (dense.length !== 1022) fail("dense props " + dense.length);
  for (let i = 0; i < layout.props.length; i++) {
    const row = layout.props[i];
    const prop = dense[i];
    if (prop.kind !== row.type || prop.art !== row.variant || prop.x !== row.x || prop.y !== row.y || (prop.block || 0) !== (row.block || 0)) {
      fail("dense prop " + i + " was not loaded as given");
    }
  }

  function legacyId(prop, lit) {
    if (prop.art) return prop.art;
    if (prop.kind === "airship") return "skiff";
    if (prop.kind === "stake") return lit ? "lamp_lit" : "lamp_cold";
    if (prop.kind === "flower") {
      const c = prop.c || "";
      if (c.indexOf("9af") !== -1 || c.indexOf("c8be") !== -1) return "flower_tide";
      if (c.indexOf("ffb") !== -1 || c.indexOf("ffe") !== -1 || c.indexOf("e7a") !== -1) return "flower_gold";
      if (c.indexOf("c6b6") !== -1 || c.indexOf("d8c6") !== -1) return "blossom";
      return "flower";
    }
    if (Art.fieldProp) return Art.fieldProp(prop, "emberhold");
    return prop.kind;
  }
  for (const prop of after) {
    if (G.propRegistry.idFor(prop, true) !== legacyId(prop, true)) {
      fail("variant changed for " + prop.kind + " at " + prop.x + "," + prop.y);
    }
  }

  const foot = (G.propFootprints || [])[0];
  const rect = layout.cottage_rect;
  const door = layout.door;
  if (!foot || !foot.blocks(rect[0] + rect[2] / 2, rect[1] + rect[3] / 2)) fail("cottage rect does not block its center");
  if (foot.blocks(door[0], door[1])) fail("cottage rect covers the door");
  if (G.walkable(rect[0] + 8, rect[1] + 8)) fail("cottage interior is walkable");
  if (G.walkable(door[0], door[1]) !== true) fail("cottage door is not walkable");

  function naive(x, y) {
    const ready = G.worldSource === "tiles" && G.propAtlasReady && G.propAtlasReady();
    for (let i = 0; i < G.PROPS.length; i++) {
      const prop = G.PROPS[i];
      if (!prop.block) continue;
      if (prop.dense && !ready) continue;
      const dx = x - prop.x;
      const dy = y - prop.y;
      if (dx * dx + dy * dy < prop.block * prop.block) return true;
    }
    const prints = G.propFootprints || [];
    for (let i = 0; i < prints.length; i++) if (prints[i].blocks(x, y)) return true;
    return false;
  }
  let compared = 0;
  for (let y = 8; y < map.h * 16; y += 64) {
    for (let x = 8; x < map.w * 16; x += 64) {
      if (naive(x, y) !== G.propGrid.blocks(x, y)) fail("prop grid disagreed at " + x + "," + y);
      compared += 1;
    }
  }
  if (G.propGrid.blocks(door[0], door[1])) fail("grid blocks the cottage door");
  if (!G.propGrid.blocks(rect[0] + rect[2] / 2, rect[1] + rect[3] / 2)) fail("grid misses the cottage");
  if (compared < 100) fail("prop grid sample was tiny");

  const tile = map.tile;
  const seen = new Uint8Array(map.w * map.h);
  const queue = [];
  function pushTile(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return;
    const i = ty * map.w + tx;
    if (seen[i]) return;
    if (!G.walkable(tx * tile + tile / 2, ty * tile + tile / 2)) return;
    seen[i] = 1;
    queue.push(i);
  }
  pushTile(Math.floor(G.WAKE.x / tile), Math.floor(G.WAKE.y / tile));
  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    const tx = i % map.w;
    const ty = (i / map.w) | 0;
    pushTile(tx + 1, ty);
    pushTile(tx - 1, ty);
    pushTile(tx, ty + 1);
    pushTile(tx, ty - 1);
  }
  function connected(x, y) {
    const tx = Math.floor(x / tile);
    const ty = Math.floor(y / tile);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = tx + dx;
        const ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
        if (seen[ny * map.w + nx]) return true;
      }
    }
    return false;
  }
  function reach(label, x, y) {
    if (!G.walkable(x, y)) fail(label + " is not walkable");
    if (!connected(x, y)) fail(label + " is cut off from the wake");
  }
  reach("wake", G.WAKE.x, G.WAKE.y);
  reach("dock", G.DOCKS.emberhold.x, G.DOCKS.emberhold.y);
  reach("lamp", G.LAMP.x, G.LAMP.y);
  reach("cottage door", door[0], door[1]);
  for (const npc of G.NPCS) reach(npc.id, npc.x, npc.y);
  const storyShards = ["shard-meadow", "shard-grove", "shard-dock", "shard-west", "shard-perch", "shard-scar", "shard-hill"];
  if (storyShards.length !== 7) fail("story shard list");
  for (const id of storyShards) {
    const shard = G.PICKUPS.find((item) => item.id === id);
    if (!shard) fail("missing " + id);
    reach(id, shard.x, shard.y);
  }
  for (const id of ["chest-orchard", "chest-meadow", "chest-perch"]) {
    const chest = (G.EXTRAS || []).find((extra) => extra.id === id);
    if (!chest) fail("missing " + id);
    reach(id, chest.x, chest.y);
  }
  for (const hook of G.HOOKS) {
    if (G.propGrid.blocks(hook.x, hook.y)) fail(hook.id + " is inside a prop");
    if (G.walkable(hook.x, hook.y)) continue;
    let approach = false;
    for (let dy = -48; dy <= 48 && !approach; dy += 8) {
      for (let dx = -48; dx <= 48 && !approach; dx += 8) {
        if (!dx && !dy) continue;
        if (G.walkable(hook.x + dx, hook.y + dy) && connected(hook.x + dx, hook.y + dy)) approach = true;
      }
    }
    if (!approach) fail(hook.id + " has no walkable approach");
  }

  const afterDash = rows.map((row) => land(row[1], row[2], row[3], row[4], row[5]));
  for (let i = 0; i < rows.length; i++) {
    if (afterDash[i] !== beforeDash[i]) {
      fail(rows[i][0] + " dash landed " + afterDash[i] + ", before decor " + beforeDash[i]);
    }
  }

  const errors = [];
  const prevError = console.error;
  console.error = function () {
    errors.push(Array.prototype.join.call(arguments, " "));
    prevError.apply(console, arguments);
  };
  try {
    const ctx = {
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      stack: [],
      draws: 0,
      save() { this.stack.push(this.globalAlpha); },
      restore() { this.globalAlpha = this.stack.pop(); },
      drawImage() { this.draws += 1; }
    };
    const tree = after.find((prop) => prop.kind === "tree");
    artCalls.length = 0;
    G.assets = { lookup() { return { ready: false }; } };
    if (!G.drawPropArt(ctx, tree, false)) fail("no-atlas tree did not draw");
    if (!artCalls.length || artCalls[0].id !== G.propRegistry.idFor(tree, false)) {
      fail("no-atlas tree did not use code art");
    }
    const denseSolid = dense.find((prop) => prop.block);
    const houseX = rect[0] + rect[2] / 2;
    const houseY = rect[1] + rect[3] / 2;
    if (!denseSolid) fail("dense layout has no solid prop");
    if (G.propAtlasReady()) fail("prop atlas counted as ready with no sheet");
    artCalls.length = 0;
    if (!G.drawPropArt(ctx, denseSolid, false)) fail("dense prop without a sheet fell through");
    if (artCalls.length) fail("dense prop drew code art without a sheet");
    if (G.propGrid.blocks(denseSolid.x, denseSolid.y)) fail("dense prop is solid without the atlas");
    const pine = dense.find((prop) => prop.x === 1710 && prop.y === 230 && prop.block);
    if (!pine) fail("dense tree at 1710,230 is missing");
    let denseSample = null;
    function solidity(prop) {
      return { walk: !G.walkable(prop.x, prop.y), dash: G.dashInside(prop.x, prop.y) };
    }
    function walkDashAgree(label, expectSolid) {
      if (!denseSample) {
        denseSample = [];
        for (let i = 0; i < dense.length && denseSample.length < 20; i++) {
          const prop = dense[i];
          if (!prop.block) continue;
          const got = solidity(prop);
          if (got.walk || got.dash) continue;
          denseSample.push(prop);
        }
        if (denseSample.length < 20) fail(label + " found " + denseSample.length + " open dense props");
      }
      const tree = solidity(pine);
      if (tree.walk !== tree.dash || tree.walk !== expectSolid) {
        fail(label + " walking at 1710,230 is " + (tree.walk ? "blocked" : "open") + " dash " + tree.dash);
      }
      for (let i = 0; i < denseSample.length; i++) {
        const got = solidity(denseSample[i]);
        if (got.walk !== got.dash || got.walk !== expectSolid) {
          fail(label + " walk and dash disagree at " + denseSample[i].x + "," + denseSample[i].y);
        }
      }
    }
    const atlasSource = G.worldSource;
    G.worldSource = "code";
    walkDashAgree("no-atlas", false);
    G.worldSource = atlasSource;
    if (G.propAtlasReady()) fail("atlas ready before the sheet");
    walkDashAgree("before atlas", false);
    if (!G.footprintBlocks(houseX, houseY)) fail("cottage rect is missing");
    if (G.footprintBlocks(door[0], door[1])) fail("cottage rect covers the door");
    const savedSource = G.worldSource;
    G.worldSource = "code";
    if (G.walkable(houseX, houseY)) fail("cottage interior is walkable without the atlas");
    if (!G.dashInside(houseX, houseY)) fail("cottage does not stop a dash without the atlas");
    if (G.dashInside(denseSolid.x, denseSolid.y)) fail("dense prop blocks a dash without the atlas");
    G.worldSource = savedSource;
    if (G.walkable(houseX, houseY)) fail("cottage interior is walkable with the tile build");
    if (!G.dashInside(houseX, houseY)) fail("cottage does not stop a dash with the tile build");
    const stones = after.find((prop) => prop.kind === "stones");
    const ship = after.find((prop) => prop.kind === "airship");
    artCalls.length = 0;
    if (G.propRenderer.draw(ctx, stones, false)) fail("stones used the prop atlas");
    G.drawPropArt(ctx, stones, false);
    G.drawPropArt(ctx, ship, false);
    if (!artCalls.some((call) => call.id === "stones")) fail("stones skipped code art");
    if (!artCalls.some((call) => call.id === "skiff")) fail("skiff skipped code art");
    const tuft = after.find((prop) => prop.kind === "tuft" && Art.fieldProp(prop, "emberhold") === "");
    if (tuft) {
      artCalls.length = 0;
      if (!G.drawPropArt(ctx, tuft, false)) fail("thinned tuft was dropped");
      if (artCalls.length) fail("thinned tuft drew a sprite");
    }
    const blits = [];
    G.spriteRenderer = {
      drawFrame(drawCtx, desc, x, y, opts) {
        blits.push({ key: desc.key, x, y, scale: opts.scale, alpha: drawCtx.globalAlpha, name: desc.frame.name, flip: !!desc.flip });
      }
    };
    G.assets = {
      lookup(key, query) {
        const row = cat.find((item) => "kenmi.prop." + item.id === key);
        return {
          ready: true,
          key,
          image: { tag: key },
          anchor: { x: row.anchor[0], y: row.anchor[1] },
          flip: !!query.flip,
          frame: { name: String(query.index || 0), x: 0, y: 0, w: row.rect[2], h: row.rect[3] }
        };
      }
    };
    const yCount = new Map();
    G.PROPS.forEach((prop) => yCount.set(prop.y, (yCount.get(prop.y) || 0) + 1));
    const kenmiTree = dense.find((prop) => prop.kind === "tree" && yCount.get(prop.y) === 1);
    if (!kenmiTree) fail("no tree with its own sort line");
    artCalls.length = 0;
    ctx.globalAlpha = 1;
    G.state.player.x = kenmiTree.x;
    G.state.player.y = kenmiTree.y - 8;
    if (!G.drawPropArt(ctx, kenmiTree, false)) fail("Kenmi tree did not draw");
    if (artCalls.length) fail("Kenmi tree also drew code art");
    if (!blits.length || blits[0].scale !== 1) fail("Kenmi tree was not scale 1");
    if (blits[0].key !== "kenmi.prop." + kenmiTree.art) fail("Kenmi tree key " + blits[0].key);
    if (!G.propAtlasReady()) fail("prop atlas did not become ready");
    if (!G.propGrid.blocks(denseSolid.x, denseSolid.y)) fail("a visible dense prop is not solid");
    if (G.worldSource !== "tiles") fail("atlas-ready solidity was not checked on the tile map");
    walkDashAgree("atlas ready", true);
    function cottageLanding(x, y, fx, fy, dt) {
      const len = Math.hypot(fx, fy) || 1;
      occupied.player.shardstep = true;
      occupied.flags.shardstep = true;
      occupied.upgrades = {};
      occupied.enemies = [];
      occupied.player.x = x;
      occupied.player.y = y;
      occupied.player.px = x;
      occupied.player.py = y;
      occupied.player.safeX = x;
      occupied.player.safeY = y;
      occupied.player.fx = fx / len;
      occupied.player.fy = fy / len;
      occupied.player.dashCd = 0;
      occupied.player.dashT = 0;
      occupied.player.hp = 40;
      occupied.player.maxHp = 40;
      occupied.player.iFrames = 0;
      occupied.player.fall = 0;
      occupied.player.grappleT = 0;
      occupied.player.hx = 0;
      occupied.player.hy = 0;
      occupied.player.dashHit = null;
      occupied.player.dashGone = 0;
      occupied.ghosts = [];
      occupied.particles = [];
      if (!G.walkable(x, y) || !G.startDash(occupied.player)) return null;
      let n = 0;
      while (occupied.player.dashT > 0 && n < 80) {
        G.updatePlayer(dt);
        n += 1;
      }
      return { x: occupied.player.x, y: occupied.player.y };
    }
    function nearSide(label, start, end) {
      if (!end) fail(label + " did not start");
      if (foot.blocks(end.x, end.y)) fail(label + " ended inside the cottage at " + end.x.toFixed(1) + "," + end.y.toFixed(1));
      const sx = start.x - houseX;
      const sy = start.y - houseY;
      const ex = end.x - houseX;
      const ey = end.y - houseY;
      if (sx * ex + sy * ey <= 0) fail(label + " landed on the far side at " + end.x.toFixed(1) + "," + end.y.toFixed(1));
      const moved = Math.hypot(end.x - start.x, end.y - start.y);
      if (moved < 1) fail(label + " stopped before the wall");
    }
    function shootCottage(label, x, y, fx, fy) {
      const slow = cottageLanding(x, y, fx, fy, 1 / 20);
      const fast = cottageLanding(x, y, fx, fy, 1 / 60);
      nearSide(label + " at 20fps", { x, y }, slow);
      nearSide(label + " at 60fps", { x, y }, fast);
      if (slow.x.toFixed(2) !== fast.x.toFixed(2) || slow.y.toFixed(2) !== fast.y.toFixed(2)) {
        fail(label + " changed with the frame rate");
      }
    }
    function approach(dx, dy, name) {
      const gap = (dx !== 0 ? rect[2] : rect[3]) / 2 + 6;
      for (let dist = Math.ceil(gap); dist <= 220; dist += 1) {
        for (let side = 0; side <= 36; side += 4) {
          for (let sign = side === 0 ? 0 : -1; sign <= 1; sign += 2) {
            if (side === 0 && sign !== 0) continue;
            const off = side * (sign || 1);
            const x = houseX + dx * dist + (dy !== 0 ? off : 0);
            const y = houseY + dy * dist + (dx !== 0 ? off : 0);
            if (foot.blocks(x, y) || !G.walkable(x, y)) continue;
            shootCottage(name, x, y, houseX - x, houseY - y);
            return;
          }
        }
      }
      fail("no walkable " + name + " approach to the cottage");
    }
    if (G.walkable(1100, 232)) shootCottage("west", 1100, 232, 1, 0);
    else fail("shardstep cottage start is not walkable");
    approach(1, 0, "east");
    approach(0, 1, "south");
    approach(-1, 1, "southwest");
    if (blits[0].x !== Math.round(kenmiTree.x) || blits[0].y !== Math.round(kenmiTree.y)) fail("Kenmi tree was not on whole pixels");
    if (!(blits[0].alpha < 0.5)) fail("hero behind a tree did not fade the canopy");
    blits.length = 0;
    G.state.player.y = kenmiTree.y + 40;
    G.drawPropArt(ctx, kenmiTree, false);
    if (blits[0].alpha < 0.9) fail("hero in front of a tree still faded it");
    const stake = after.find((prop) => prop.kind === "stake");
    blits.length = 0;
    G.reduceMotion = true;
    G.anim = 2;
    G.drawPropArt(ctx, stake, true);
    if (!blits.length || blits[blits.length - 1].name !== "0") fail("reduced motion lamp did not hold frame 0");
    G.reduceMotion = false;
    G.anim = 0.2;
    blits.length = 0;
    G.drawPropArt(ctx, stake, true);
    if (blits[blits.length - 1].name !== "1") fail("lamp flicker frame was " + (blits[blits.length - 1] && blits[blits.length - 1].name));
    const cold = new Uint8ClampedArray([200, 180, 40, 255, 10, 10, 10, 255]);
    G.recolorCold(cold);
    if (cold[4] !== 10 || !(cold[2] > cold[0])) fail("unlit lamp recolor missed the glass");
    const chest = (G.EXTRAS || []).find((extra) => extra.kind === "chest");
    const openT = G.chestOpenT;
    G.chestOpenT = function () { return 0.3; };
    blits.length = 0;
    G.drawChest(ctx, chest);
    if (blits[blits.length - 1].name !== "1") fail("chest opening frame was " + (blits[blits.length - 1] && blits[blits.length - 1].name));
    G.chestOpenT = function () { return 1; };
    blits.length = 0;
    G.drawChest(ctx, chest);
    if (blits[blits.length - 1].name !== "3") fail("open chest frame was " + (blits[blits.length - 1] && blits[blits.length - 1].name));
    G.chestOpenT = openT;
    G.assets = { lookup() { return { ready: false }; } };
    artCalls.length = 0;
    if (G.propRenderer.drawChest(ctx, chest)) fail("no-atlas chest used Kenmi frames");
    const fence = after.find((prop) => prop.kind === "fence_up");
    if (!fence) fail("no fence post to measure");
    if (!G.SpriteRenderer) {
      vm.runInContext(fs.readFileSync("js/assets/renderer.js", "utf8"), context, { filename: "js/assets/renderer.js" });
    }
    const paintCalls = [];
    ctx.drawImage = function () { paintCalls.push(Array.prototype.slice.call(arguments)); ctx.draws += 1; };
    function fencePlaces(frame) {
      paintCalls.length = 0;
      G.assets = {
        lookup(key) {
          if (key !== "kenmi.prop.fence") return { ready: false };
          return { ready: true, key, image: { tag: "fence" }, anchor: { x: 8, y: 62 }, frame };
        }
      };
      G.propRenderer.fence.epoch = -1;
      if (!G.propRenderer.draw(ctx, fence, false)) fail("fence strip did not draw");
      return paintCalls.slice();
    }
    const fenceFull = { name: "0", x: 3, y: 5, w: 16, h: 62, ox: 0, oy: 0 };
    const fenceTrim = { name: "0", x: 3, y: 5, w: 8, h: 60, ox: 4, oy: 2 };
    const fullFence = fencePlaces(fenceFull);
    const trimFence = fencePlaces(fenceTrim);
    if (!fullFence.length || !trimFence.length) fail("fence strip did not blit");
    function cellOrigin(call, frame) {
      const cellX = (frame.ox || 0) + (call[1] - frame.x);
      const cellY = (frame.oy || 0) + (call[2] - frame.y);
      return { x: call[5] - cellX, y: call[6] - cellY };
    }
    const fullOrigins = fullFence.map((call) => cellOrigin(call, fenceFull));
    for (const call of trimFence) {
      if (call[1] < fenceTrim.x || call[2] < fenceTrim.y || call[1] + call[3] > fenceTrim.x + fenceTrim.w || call[2] + call[4] > fenceTrim.y + fenceTrim.h) {
        fail("fence sampled outside its trimmed frame");
      }
      const origin = cellOrigin(call, fenceTrim);
      if (!fullOrigins.some((row) => row.x === origin.x && row.y === origin.y)) fail("trimmed fence anchor drifted");
    }
    context.document = {
      createElement() {
        const canvas = { width: 1, height: 1 };
        canvas.getContext = function () {
          return {
            drawImage() {},
            getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }; },
            putImageData() {}
          };
        };
        return canvas;
      }
    };
    const realRenderer = new G.SpriteRenderer(null);
    G.spriteRenderer = realRenderer;
    function drawnAnchor(prop, lit, frame, anchor) {
      paintCalls.length = 0;
      G.assets = {
        lookup(key) {
          return { ready: true, key, image: { tag: key }, anchor, flip: false, frame };
        }
      };
      if (!G.propRenderer.draw(ctx, prop, lit)) fail("trimmed prop did not draw");
      const call = paintCalls[paintCalls.length - 1];
      if (!call) fail("trimmed prop did not blit");
      return {
        x: call[5] + (anchor.x - (frame.ox || 0)),
        y: call[6] + (anchor.y - (frame.oy || 0))
      };
    }
    const lampFoot = { x: Math.round(stake.x), y: Math.round(stake.y) };
    const lampAnchor = { x: 8, y: 46 };
    const lampFull = drawnAnchor(stake, false, { name: "0", x: 1, y: 2, w: 16, h: 48, ox: 0, oy: 0 }, lampAnchor);
    const lampTrim = drawnAnchor(stake, false, { name: "0", x: 1, y: 2, w: 13, h: 44, ox: 3, oy: 4 }, lampAnchor);
    if (lampFull.x !== lampFoot.x || lampFull.y !== lampFoot.y) fail("untrimmed lamp anchor missed the foot");
    if (lampTrim.x !== lampFull.x || lampTrim.y !== lampFull.y) fail("unlit lamp anchor drifted when the frame was trimmed");
    const other = dense.find((prop) => prop.kind === "tree");
    const otherFoot = { x: Math.round(other.x), y: Math.round(other.y) };
    const treeAnchor = { x: 32, y: 63 };
    const treeFull = drawnAnchor(other, false, { name: "0", x: 4, y: 6, w: 64, h: 80, ox: 0, oy: 0 }, treeAnchor);
    const treeTrim = drawnAnchor(other, false, { name: "0", x: 4, y: 6, w: 50, h: 70, ox: 6, oy: 5 }, treeAnchor);
    if (treeFull.x !== otherFoot.x || treeFull.y !== otherFoot.y) fail("untrimmed tree anchor missed the foot");
    if (treeTrim.x !== treeFull.x || treeTrim.y !== treeFull.y) fail("trimmed tree anchor drifted");
    G.viewW = 220;
    G.viewH = 220;
    G.zoom = 1;
    const play = G.state;
    play.camX = kenmiTree.x;
    play.camY = kenmiTree.y;
    const view = G.viewRect(160);
    const near = G.propGrid.near(view.l, view.t, view.r, view.b);
    if (!near.some((prop) => prop === kenmiTree)) fail("draw cull dropped the tree at the camera");
    const far = G.PROPS.find((prop) => Math.hypot(prop.x - kenmiTree.x, prop.y - kenmiTree.y) > 900);
    if (far && near.some((prop) => prop === far)) fail("draw cull kept a far prop");
    G.viewW = 1;
    G.viewH = 1;
    play.player.x = kenmiTree.x;
    play.player.y = kenmiTree.y - 40;
    let list = G.entityList(play);
    const behindHero = list.findIndex((ent) => Math.abs(ent.y - (play.player.y + 0.01)) < 0.001);
    const behindTree = list.findIndex((ent) => Math.abs(ent.y - kenmiTree.y) < 0.001);
    if (behindHero < 0 || behindTree < 0 || !(behindHero < behindTree)) fail("hero behind a tree sorted in front");
    play.player.y = kenmiTree.y + 40;
    list = G.entityList(play);
    const frontHero = list.findIndex((ent) => Math.abs(ent.y - (play.player.y + 0.01)) < 0.001);
    const frontTree = list.findIndex((ent) => Math.abs(ent.y - kenmiTree.y) < 0.001);
    if (frontHero < 0 || frontTree < 0 || !(frontHero > frontTree)) fail("hero in front of a tree sorted behind");
  } finally {
    console.error = prevError;
  }
  if (errors.length) fail("console errors: " + errors[0]);
  console.log("kenmi props ok");
}

function runGroundChecks() {
  const files = [
    "js/assets/manifest.js",
    "js/assets/sheet.js",
    "js/assets/registry.js",
    "js/tiles/tmjmap.js",
    "js/tiles/renderer.js",
    "js/tiles/skyedge.js",
    "js/tiles/skymask.js",
    "js/tiles/bridge.js",
    "js/tiles/dashassist.js",
    "js/tiles/adopt.js"
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) fail("missing " + file);
    if (!html.includes('src="' + file + '"')) fail("page omits " + file);
    if (!sw.includes('"' + file + '"')) fail("precache omits " + file);
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  }
  if (!sw.includes('"js/content/maps/emberhold.tmj"')) fail("precache omits the tile map");
  if (fs.existsSync("js/tiles/autotiler.js")) fail("the autotiler is still in the game");
  const drawJs = readSources(FIELD_DRAW);
  const adoptJs = fs.readFileSync("js/tiles/adopt.js", "utf8");
  if (!drawJs.includes("SF._drawTileGround") || !adoptJs.includes("framesReady")) fail("ground draw does not ask the registry");
  if (!drawJs.includes('SF.worldSource !== "tiles"') || !drawJs.includes('SF.islandId !== "emberhold"')) {
    fail("tile ground can draw without the tile world");
  }
  if (!drawJs.includes("SF._tileGroundOn = false")) fail("code ground does not stay in charge when tiles are absent");
  if (!drawJs.includes("!SF._tileGroundOn")) fail("code cliff fronts still draw over the tile ground");
  if (!drawJs.includes("paintActGround")) fail("code ground was removed");
  const G = context.SF;
  const doc = JSON.parse(fs.readFileSync("js/content/maps/emberhold.tmj", "utf8"));
  if (JSON.stringify(doc).includes("volcano-dim") || JSON.stringify(doc).includes("/workspace/kenmi")) {
    fail("the tile map still points at a private sheet");
  }
  const map = G.TmjMap.load(doc);
  const wake = map.markers.find((m) => m.name === "wake");
  if (!wake || !map.isWalkable(wake.x, wake.y)) fail("wake is not on the tile map");
  const seen = map.reachableFrom(Math.floor(wake.x / map.tile), Math.floor(wake.y / map.tile));
  const reach = [];
  for (let i = 0; i < seen.length; i++) if (seen[i]) reach.push(i);
  for (const mark of map.markers) {
    if (!map.isWalkable(mark.x + 0.01, mark.y + 0.01)) fail(mark.name + " is not on walkable ground");
  }
  const plainGroups = new Set(["grass", "earth-top", "path", "ash", "grass-patch", "decor", "scar-decor", "fx", "ash-patch", "ash-low"]);
  const plainNames = new Set(["shade", "shade_w", "shade_e"]);
  const tileDoc = JSON.parse(fs.readFileSync("tools/ehmap/tileset.json", "utf8"));
  const gidName = new Map();
  const sheetHeaders = new Map();
  for (const header of doc.tilesets) {
    if (!header.name || !header.name.startsWith("kenmi-")) continue;
    sheetHeaders.set(header.name.slice("kenmi-".length), header);
  }
  for (const [name, tile] of Object.entries(tileDoc.tiles)) {
    const header = sheetHeaders.get(tile.sheet);
    if (!header) fail("tile " + name + " has no sheet header");
    const gid = header.firstgid + tile.r * header.columns + tile.c;
    const group = tile.group || "";
    gidName.set(gid, { name, group, plain: plainGroups.has(group) || plainNames.has(name) });
  }
  const visual = [];
  function collectVisual(layers) {
    for (const layer of layers) {
      if (layer.type === "group") collectVisual(layer.layers || []);
      else if (layer.type === "tilelayer" && layer.name !== "collision" && layer.name !== "height") visual.push(layer.data);
    }
  }
  collectVisual(doc.layers);
  let invisible = 0;
  let samplePlain = "";
  for (let i = 0; i < map.blocked.length; i++) {
    if (!map.blocked[i]) continue;
    let top = null;
    for (let layer = visual.length - 1; layer >= 0 && !top; layer--) {
      const gid = visual[layer][i] & 0x1fffffff;
      if (gid) top = gidName.get(gid) || { name: "gid" + gid, plain: true };
    }
    if (top && top.plain) {
      invisible += 1;
      if (!samplePlain) samplePlain = top.name + " @ " + (i % map.w) + "," + ((i / map.w) | 0);
    }
  }
  if (invisible) fail(invisible + " blocked cells are drawn as walkable ground (" + samplePlain + ")");
  const zoneIds = new Set();
  for (const zone of map.zones) {
    if (zone.id.indexOf("terrace:") === 0) continue;
    zoneIds.add(zone.id);
  }
  const mainZones = ["grove", "meadow", "hill", "scar", "cinder", "ledge", "hookledge", "hollow", "wake", "perch", "west", "lip", "dock", "rope", "cottage", "wake-path"];
  for (const id of mainZones) {
    if (!zoneIds.has(id)) fail("the tile map is missing the " + id + " zone");
  }
  const layoutDiff = spawnSync("git", ["diff", "origin/main", "--", "js/content/maps/v2layout.js"], { encoding: "utf8" });
  if (layoutDiff.status !== 0 && layoutDiff.status !== 1) fail("could not diff v2layout.js");
  const layoutLines = (layoutDiff.stdout || "").split("\n").filter((line) => (
    (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---")
  ));
  layoutLines.forEach((line) => {
    if (/vault|vledge|stampTrail\(cinderCircles/.test(line)) return;
    if (/propGrid|PROPS|props\[|p\.block|var props|var i, p|if \(props\)|if \(!r\)|dx = |dy = |dx \* dx|Same gate as the dash|for \(i = 0|^[+-]\s*\}$/.test(line)) return;
    fail("code-art v2layout.js changed outside the vault gate: " + line);
  });
  const layoutSrc = fs.readFileSync("js/content/maps/v2layout.js", "utf8");
  if (!layoutSrc.includes('seal: "vaultOpen"')) fail("v2layout is missing the vault collision seal");
  if (/SKY_INSET|tx === 124|tx >= 120/.test(adoptJs)) fail("edge insets are still hard-coded in adopt.js");
  const drawJsSky = readSources(FIELD_DRAW);
  const skyStops = ["#1a1038", "#4c356c", "#e39a8c", "#f0c6ae", "#2a1860", "#6a4a86", "#f0b59a", "#f8d7b4"];
  for (const stop of skyStops) {
    if (!drawJsSky.includes(stop)) fail("code-art sky is missing main's stop " + stop);
  }
  const ropeCol = 87;
  for (let y = 83; y <= 88; y++) {
    if (map.blocked[y * map.w + ropeCol]) fail("the drawn rope bridge is blocked at row " + y);
    if (!map.blocked[y * map.w + ropeCol - 1] || !map.blocked[y * map.w + ropeCol + 1]) {
      fail("the rope bridge is walkable beside the planks at row " + y);
    }
  }
  let stairWide = 0;
  for (let y = 46; y <= 48; y++) {
    let run = 0;
    for (let x = 110; x < 130; x++) if (map.stair[y * map.w + x]) run += 1;
    if (run > stairWide) stairWide = run;
  }
  if (stairWide !== 1) fail("the Scar step column is " + stairWide + " tiles wide");
  if (G.tilesReady()) fail("tiles counted as ready before an atlas loaded");
  const byKey = {};
  map.needed.forEach((spec) => {
    if (!byKey[spec.key]) byKey[spec.key] = { key: spec.key, atlas: "assets/atlas/field.png", code: "ground", frames: [] };
    if (!byKey[spec.key].frames.some((frame) => frame.name === spec.frame)) {
      byKey[spec.key].frames.push({ name: spec.frame, x: 0, y: 0, w: 16, h: 16 });
    }
  });
  const full = new G.AssetRegistry(G.AssetManifest.fromData({ entries: Object.values(byKey) }));
  if (map.framesReady(full)) fail("a partial atlas counted as ready");
  full.noteImage("assets/atlas/field.png", { width: 16, height: 16 });
  if (!map.framesReady(full)) fail("a complete atlas was not ready");
  const one = Object.values(byKey);
  one[0] = Object.assign({}, one[0], { atlas: "assets/atlas/other.png" });
  const partial = new G.AssetRegistry(G.AssetManifest.fromData({ entries: one }));
  partial.noteImage("assets/atlas/field.png", { width: 16, height: 16 });
  if (partial && map.framesReady(partial)) fail("one missing sheet still counted as ready");
  G.worldSource = "";
  G.assets = null;
  if (G.adoptTileWorld(map, null) !== "code") fail("a missing atlas adopted the tile world");
  if (G.worldSource !== "code") fail("fallback did not stay on the code world");
  const meadow = G.walkable(0, 20);
  G.worldSource = "";
  G.assets = full;
  G._pendingMap = map;
  if (G.adoptTileWorld(map, null) !== "tiles") fail("a complete atlas did not adopt the tile world");
  if (G.walkable(wake.x, wake.y) !== true) fail("wake is blocked after adoption");
  if (G.islandId === "emberhold" && G.zoneAt(wake.x, wake.y).id === "hush") fail("wake has no zone");
  G.mountIsland("cinderveil");
  if (G.worldSource === "tiles" && G.walkable(G.WAKE.x, G.WAKE.y) !== meadow && meadow) {
    /* cinder uses the old walk */
  }
  const before = G.walkable;
  const cinderOpen = G.walkable(G.DOCKS.cinderveil.x, G.DOCKS.cinderveil.y);
  if (!cinderOpen) fail("cinder dock is blocked by the emberhold map");
  G.mountIsland("emberhold");
  if (G.worldSource !== "tiles" || !G.tileMap) fail("test walk reach: tile world was not adopted");
  const missedTile = walkReach("emberhold", G.WAKE, [
    { name: "Bram", x: bram.x, y: bram.y },
    { name: "Wren", x: G.npcById("wren").x, y: G.npcById("wren").y },
    { name: "goat chest", x: G.EXTRAS.find((ex) => ex.id === "chest-goat").x, y: G.EXTRAS.find((ex) => ex.id === "chest-goat").y }
  ]);
  if (missedTile.length) fail("test walk reach: " + missedTile.join(", ") + " unreachable on the tile map from the Waking Stones");
  // f2eb25e painted 80 cells of kenmi-grassMid (gid 161) into open sky:
  // a slab off the west edge (x 40–44, y 50–65) and a bar north of
  // Maren's Cottage (y 10, x 62–87, plus three corner cells). Those
  // cells are empty ground and blocked sky, the same as at 0d265fb.
  function tileLayerData(layers, name) {
    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      if (layer.type === "group") {
        const found = tileLayerData(layer.layers || [], name);
        if (found) return found;
      } else if (layer.name === name && layer.data) return layer.data;
    }
    return null;
  }
  const skyGround = tileLayerData(doc.layers, "L0/ground");
  const skyHeight = tileLayerData(doc.layers, "height");
  const skyCollision = tileLayerData(doc.layers, "collision");
  if (!skyGround || !skyHeight || !skyCollision) fail("sky grass check is missing a layer");
  const skyCells = [];
  function addSkyRow(y, xs) {
    for (let xi = 0; xi < xs.length; xi++) skyCells.push(y * map.w + xs[xi]);
  }
  addSkyRow(10, [62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87]);
  addSkyRow(11, [62, 87]);
  addSkyRow(12, [87]);
  addSkyRow(50, [40]);
  addSkyRow(51, [40]);
  addSkyRow(52, [40]);
  addSkyRow(53, [40]);
  addSkyRow(54, [40]);
  addSkyRow(55, [40, 41]);
  addSkyRow(56, [40, 41, 42, 43]);
  addSkyRow(57, [40, 41, 42, 43, 44]);
  addSkyRow(58, [40, 41, 42, 43, 44]);
  addSkyRow(59, [40, 41, 42, 43, 44]);
  addSkyRow(60, [40, 41, 42, 43, 44]);
  addSkyRow(61, [40, 41, 42, 43]);
  addSkyRow(62, [40, 41, 42, 43]);
  addSkyRow(63, [40, 41, 42, 43]);
  addSkyRow(64, [40, 41, 42, 43]);
  addSkyRow(65, [40, 41, 42, 43]);
  if (skyCells.length !== 80) fail("sky grass cell list is " + skyCells.length);
  const adoptedGround = map.layers.find((layer) => layer.name === "L0/ground");
  if (!adoptedGround) fail("L0/ground is missing after adopt");
  for (let si = 0; si < skyCells.length; si++) {
    const i = skyCells[si];
    const tx = i % map.w;
    const ty = (i / map.w) | 0;
    const gid = skyGround[i] & 0x1fffffff;
    const cx = tx * map.tile + map.tile / 2;
    const cy = ty * map.tile + map.tile / 2;
    if (gid !== 0 || adoptedGround.data[i] !== 0 || skyHeight[i] !== 0 || skyCollision[i] !== 1582 || map.blocked[i] !== 1 || G.walkable(cx, cy)) {
      fail("stray sky grass at " + tx + "," + ty +
        " ground " + gid + " height " + skyHeight[i] + " collision " + skyCollision[i] +
        " walkable " + G.walkable(cx, cy));
    }
  }
  // The grove lip is a height edge. A height step that is not a stair is a
  // wall, and cliff art on a stair cell is a wall once real pixels load.
  // The stub atlas has no pixels, so the art check reads the cliff layers.
  function seamCell(tx, ty) {
    return ty >= 20 && ty <= 28 && ((tx >= 41 && tx <= 44) || (tx >= 58 && tx <= 62));
  }
  // 161 is the opaque grass fill. 189/203/217/231 are the stone stair treads
  // (kenmi-stone column c9, rows 1-4) painted on the ground layer. Edge gids
  // and any cliff-role tile still read as sky once pixels load.
  const openGround = { 161: 1, 189: 1, 203: 1, 217: 1, 231: 1 };
  let seam = 0;
  let blockedArt = "";
  for (let sy = 20; sy <= 28; sy++) {
    for (let sx = 41; sx <= 62; sx++) {
      if (!seamCell(sx, sy)) continue;
      const i = sy * map.w + sx;
      if (map.stair[i]) seam += 1;
      else if (!blockedArt) blockedArt = "seam " + sx + "," + sy + " is not a stair";
      for (let li = 0; li < map.layers.length; li++) {
        const layer = map.layers[li];
        const gid = layer.data[i];
        if (!gid) continue;
        if (layer.role === "cliffs" && !blockedArt) blockedArt = "cliff art on stair " + sx + "," + sy;
        if (layer.role === "ground" && !openGround[gid] && !blockedArt) {
          blockedArt = "ground blocker " + gid + " on stair " + sx + "," + sy;
        }
      }
    }
  }
  if (seam < 20) fail("test walk reach: Lampfoot stair seam is " + seam + " tiles");
  if (blockedArt) fail("test walk reach: " + blockedArt);
  const treadAt = { 41: 231, 42: 217, 43: 203, 44: 189, 58: 189, 59: 203, 60: 217, 61: 231, 62: 189 };
  const treadLayer = map.layers.find((layer) => layer.name === "L1/ground");
  if (!treadLayer) fail("test walk reach: stair tread layer is missing");
  for (let sy = 20; sy <= 28; sy++) {
    for (const sx of Object.keys(treadAt)) {
      const got = treadLayer.data[sy * map.w + Number(sx)];
      if (got !== treadAt[sx]) fail("test walk reach: stair tread at " + sx + "," + sy + " is " + got);
    }
  }
  const denseLayout = JSON.parse(fs.readFileSync("js/content/props/emberhold-dense.json", "utf8"));
  const solids = [];
  denseLayout.props.forEach((p) => {
    if (p.block) solids.push({ type: p.type, x: p.x, y: p.y, block: p.block });
  });
  (G.PROPS || []).forEach((p) => {
    if (p.block) solids.push({ type: p.kind, x: p.x, y: p.y, block: p.block });
  });
  function coversStair(p) {
    let ty, tx;
    for (ty = 20; ty <= 28; ty++) {
      for (tx = 41; tx <= 62; tx++) {
        if (!seamCell(tx, ty)) continue;
        const left = tx * 16;
        const top = ty * 16;
        const right = left + 16;
        const bot = top + 16;
        const nx = Math.max(left, Math.min(p.x, right));
        const ny = Math.max(top, Math.min(p.y, bot));
        if ((p.x - nx) * (p.x - nx) + (p.y - ny) * (p.y - ny) < p.block * p.block) return true;
      }
    }
    return false;
  }
  for (let si = 0; si < solids.length; si++) {
    if (coversStair(solids[si])) {
      fail("test walk reach: " + solids[si].type + " covers a Lampfoot stair at " +
        (solids[si].x / 16).toFixed(2) + "," + (solids[si].y / 16).toFixed(2));
    }
  }
  function stickWest(px, py) {
    const tile = map.tile;
    function cellOf(x, y) {
      const tx = Math.floor(x / tile);
      const ty = Math.floor(y / tile);
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return -1;
      return ty * map.w + tx;
    }
    function blockedByProp(x, y) {
      let i, p, dx, dy;
      for (i = 0; i < solids.length; i++) {
        p = solids[i];
        dx = x - p.x;
        dy = y - p.y;
        if (dx * dx + dy * dy < p.block * p.block) return true;
      }
      return false;
    }
    function stepOk(x0, y0p, x1, y1p) {
      const n = Math.max(1, Math.ceil(Math.abs(x1 - x0) / 2));
      let i, t, x, a, b;
      for (i = 0; i <= n; i++) {
        t = i / n;
        x = x0 + (x1 - x0) * t;
        if (!G.walkable(x, y0p) || blockedByProp(x, y0p)) return false;
      }
      a = cellOf(x0, y0p);
      b = cellOf(x1, y1p);
      if (a < 0 || b < 0) return false;
      if (a !== b && !map.stair[a] && !map.stair[b] && map.height[a] !== map.height[b]) return false;
      return true;
    }
    let x = px;
    let guard = 0;
    if (!G.walkable(x, py) || blockedByProp(x, py)) return x;
    while (guard < 2000 && stepOk(x, py, x - 2, py)) {
      x -= 2;
      guard += 1;
    }
    return x;
  }
  const dellX = stickWest(58 * 16 + 8, 21 * 16 + 8);
  if (dellX >= 40 * 16) fail("test walk reach: stick west from Dell Row stops at x " + (dellX / 16).toFixed(1));
  const gapX = stickWest(62 * 16 + 8, 26 * 16 + 8);
  if (gapX >= 40 * 16) fail("test walk reach: stick west from the grove stops at x " + (gapX / 16).toFixed(1));
  // NPC rings are 34px. A body on y21 or y26 at the lip stops the straight push.
  (G.NPCS || []).forEach((npc) => {
    [21 * 16 + 8, 26 * 16 + 8].forEach((ly) => {
      for (let lx = 40 * 16 + 8; lx <= 46 * 16 + 8; lx += 8) {
        const dx = lx - npc.x;
        const dy = ly - npc.y;
        if (dx * dx + dy * dy <= 34 * 34) {
          fail("test walk reach: " + npc.id + " stands in the Lampfoot lane at " +
            (npc.x / 16).toFixed(1) + "," + (npc.y / 16).toFixed(1));
        }
      }
    });
  });
  if (!map.edgeInsets || !map.edgeInsets.length) fail("the map has no edge-insets");
  const cinderWest = map.edgeInsets.find((box) => box.side === "w" && box.inset === 6 && box.x === 127);
  if (!cinderWest) fail("Cinderstep west shore inset is not 6px in the map");
  const shoreY = (cinderWest.y + 4) * map.tile + 8;
  const shoreX = cinderWest.x * map.tile;
  if (!G.walkable(shoreX + 6, shoreY)) fail("Cinderstep west shore is closed 6px in");
  if (G.walkable(shoreX + 5, shoreY)) fail("Cinderstep west shore still walks 5px from the sky");
  const hookCorner = map.edgeInsets.find((box) => box.name === "hook-nw" || (box.side === "nw" && box.inset === 8));
  if (!hookCorner) fail("hook corner inset is missing from the map");
  const baseDash = G.DASH_REACH;
  if (Math.abs(G.DASH_SPEED * G.DASH_TIME - G.DASH_REACH) > 1e-6) fail("dash speed is not derived from DASH_REACH");
  const shardDash = G.DASH_SPEED_PLUS * G.DASH_TIME;
  // Tile edge to tile edge, plus the 5px foot inset on each shore.
  const FOOT_INSET = 5;
  const designed = [
    { name: "shard-alcove", x: 2200, y: 160, inland: [1880, 296], px: 58, reach: baseDash },
    { name: "wrong-sky", x: 2240, y: 144, inland: [1880, 296], px: 58, reach: baseDash },
    { name: "shard-hook", x: 2000, y: 560, inland: [1848, 680], px: 58, reach: baseDash },
    { name: "shard-step", x: 2296, y: 904, inland: [2040, 888], px: 122, reach: shardDash }
  ];
  function openComponent(tx, ty) {
    const w = map.w;
    const h = map.h;
    const seen = new Uint8Array(w * h);
    tx = tx | 0;
    ty = ty | 0;
    if (tx < 0 || ty < 0 || tx >= w || ty >= h || map.blocked[ty * w + tx]) return seen;
    const q = [ty * w + tx];
    seen[q[0]] = 1;
    for (let qi = 0; qi < q.length; qi++) {
      const i = q[qi];
      const x = i % w;
      const y = (i / w) | 0;
      if (x + 1 < w && !seen[i + 1] && !map.blocked[i + 1]) { seen[i + 1] = 1; q.push(i + 1); }
      if (x > 0 && !seen[i - 1] && !map.blocked[i - 1]) { seen[i - 1] = 1; q.push(i - 1); }
      if (y + 1 < h && !seen[i + w] && !map.blocked[i + w]) { seen[i + w] = 1; q.push(i + w); }
      if (y > 0 && !seen[i - w] && !map.blocked[i - w]) { seen[i - w] = 1; q.push(i - w); }
    }
    return seen;
  }
  function shoresOf(mask) {
    const w = map.w;
    const h = map.h;
    const out = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const x = i % w;
      const y = (i / w) | 0;
      const edge = x === 0 || y === 0 || x + 1 === w || y + 1 === h ||
        !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w];
      if (edge) out.push(x, y);
    }
    return out;
  }
  function tileSep(ax, ay, bx, by) {
    const tile = map.tile;
    const aL = ax * tile;
    const aR = aL + tile;
    const aT = ay * tile;
    const aB = aT + tile;
    const bL = bx * tile;
    const bR = bL + tile;
    const bT = by * tile;
    const bB = bT + tile;
    const dx = aL > bR ? aL - bR : bL > aR ? bL - aR : 0;
    const dy = aT > bB ? aT - bB : bT > aB ? bT - aB : 0;
    return Math.hypot(dx, dy);
  }
  function insetGap(marker, inland) {
    const tile = map.tile;
    const island = openComponent(Math.floor(marker[0] / tile), Math.floor(marker[1] / tile));
    const main = openComponent(Math.floor(inland[0] / tile), Math.floor(inland[1] / tile));
    if (!island[Math.floor(marker[1] / tile) * map.w + Math.floor(marker[0] / tile)]) fail("gap marker is not on open ground");
    if (!main[Math.floor(inland[1] / tile) * map.w + Math.floor(inland[0] / tile)]) fail("gap mainland sample is not on open ground");
    const a = shoresOf(island);
    const b = shoresOf(main);
    let best = Infinity;
    for (let i = 0; i < a.length; i += 2) {
      for (let j = 0; j < b.length; j += 2) {
        const dist = tileSep(a[i], a[i + 1], b[j], b[j + 1]) + FOOT_INSET * 2;
        if (dist > 0 && dist < best) best = dist;
      }
    }
    return best;
  }
  const gapReport = [];
  let hookGap = null;
  let stepGap = null;
  for (const gap of designed) {
    const mark = map.markers.find((m) => m.name === gap.name);
    const at = mark ? [mark.x, mark.y] : [gap.x, gap.y];
    const dist = insetGap(at, gap.inland);
    if (!(dist > 0)) fail(gap.name + " is connected to the mainland");
    if (Math.abs(dist - gap.px) > 4) fail(gap.name + " gap is " + dist.toFixed(1) + "px, expected " + gap.px + "px");
    if (gap.reach === baseDash && dist > baseDash) fail(gap.name + " is out of a normal dash (" + dist.toFixed(1) + "px)");
    if (gap.reach === shardDash && dist <= baseDash) fail(gap.name + " no longer needs Shardstep (" + dist.toFixed(1) + "px)");
    if (dist > shardDash) fail(gap.name + " is out of Shardstep (" + dist.toFixed(1) + "px)");
    if (gap.name === "shard-hook") hookGap = dist;
    if (gap.name === "shard-step") stepGap = dist;
    gapReport.push(gap.name + " " + dist.toFixed(1) + "px");
  }
  if (hookGap == null || hookGap > baseDash) fail("hook ledge is not a normal dash");
  if (Math.abs(shardDash - G.DASH_REACH_PLUS) > 1e-6) fail("Shardstep speed is not derived from DASH_REACH_PLUS");
  if (G.DASH_REACH_PLUS < 145) fail("Shardstep reach is under 145px");
  const longReach = baseDash * G.LONGSTEP;
  if (stepGap == null || stepGap <= longReach) fail("long step can cross the Shardstep ledge (" + stepGap + "px, long step " + longReach + ")");
  if (stepGap == null || baseDash + FOOT_INSET * 2 >= stepGap - FOOT_INSET * 2) {
    fail("normal dash plus foot insets reaches the Shardstep ledge");
  }
  const skyPx = new Uint8Array(16 * 16);
  skyPx.fill(255);
  for (let sy = 0; sy < 16; sy++) for (let sx = 0; sx < 7; sx++) skyPx[sy * 16 + sx] = 0;
  const skyEdge = G.skyDepths(skyPx, 16, 16);
  if (!skyEdge || skyEdge[0] !== 7 || skyEdge[1] || skyEdge[2] || skyEdge[3]) {
    fail("sky depth missed a 7px transparent west edge " + skyEdge);
  }
  if (skyEdge[0] + G.SKY_CLEAR !== 12) fail("feet would not keep 5px of paint past drawn sky");
  const skyGrid = new Uint8Array(20 * 20);
  skyGrid.fill(1);
  skyGrid[10 * 20 + 10] = 0;
  const grown = G.growSkyMask(skyGrid, 20, 20);
  if (!grown.near5[10 * 20 + 15]) fail("a pixel 5px from sky stayed open");
  if (grown.near5[10 * 20 + 16]) fail("a pixel 6px from sky was closed");
  if (!grown.near3[10 * 20 + 13] || grown.near3[10 * 20 + 14]) fail("bridge clearance is not 3px");
  if (!grown.near5[14 * 20 + 13]) fail("a diagonal within 5px of sky stayed open");
  if (G.SKY_ALPHA !== 64) fail("SKY_ALPHA is " + G.SKY_ALPHA + ", drop shadow would count as ground");
  const shadowPx = new Uint8Array(16 * 16);
  for (let sy = 0; sy < 16; sy++) {
    shadowPx[sy * 16 + 8] = 255;
    shadowPx[sy * 16 + 7] = 40;
    shadowPx[sy * 16 + 6] = 40;
    shadowPx[sy * 16 + 5] = 40;
  }
  const shadowGround = new Uint8Array(16 * 16);
  for (let si = 0; si < shadowPx.length; si++) if (shadowPx[si] > G.SKY_ALPHA) shadowGround[si] = 1;
  if (shadowGround[7]) fail("drop shadow at alpha 40 counted as ground");
  if (!shadowGround[8]) fail("island paint was not opaque");
  const shadowNear = G.growSkyMask(shadowGround, 16, 16);
  if (!shadowNear.near5[7]) fail("a foot on the drop shadow was not within 5px of sky");
  const keepWalk = G.walkable;
  G.walkable = function (x, y) { return x >= 70 && x <= 180 && y >= -40 && y <= 40; };
  const aimIn = 40 * Math.PI / 180;
  const turned = G.guideDash(0, 0, Math.cos(aimIn), Math.sin(aimIn), baseDash);
  if (!turned) fail("dash assist ignored a miss inside 20 degrees");
  if (!G.walkable(turned.x * baseDash, turned.y * baseDash)) fail("dash assist aimed off the ground");
  const aimWide = 80 * Math.PI / 180;
  if (G.guideDash(0, 0, Math.cos(aimWide), Math.sin(aimWide), baseDash)) fail("dash assist turned more than its angle");
  G.walkable = keepWalk;
  let walkCliff = 0;
  for (let li = 0; li < map.layers.length; li++) {
    const layer = map.layers[li];
    if (layer.role !== "cliffs") continue;
    for (let i = 0; i < layer.data.length; i++) if (layer.data[i] && !map.blocked[i]) walkCliff += 1;
  }
  if (walkCliff < 100) fail("walkable cliff art is missing from the ground pass");
  for (let fi = 0; fi < map.faces.length; fi++) {
    const cell = map.faces[fi];
    const ci = (cell.y / map.tile) * map.w + cell.x / map.tile;
    if (!map.blocked[ci]) fail("a walkable cliff still sorts over the hero");
  }
  // Cinderstep jump rows. y416 is cliff face, so the scan stops at y408.
  // The close shore is the jump; the approved steps further along stay wider.
  (function lowerEdge() {
    const tile = map.tile;
    const main = openComponent(Math.floor(1880 / tile), Math.floor(320 / tile));
    const cin = openComponent(Math.floor(2200 / tile), Math.floor(160 / tile));
    let best = Infinity;
    let measured = 0;
    for (let y = 304; y <= 408; y += 8) {
      const ty = Math.floor(y / tile);
      let mainE = -1;
      let cinW = 1e9;
      for (let x = 0; x < map.w; x++) {
        const i = ty * map.w + x;
        if (main[i] && x > mainE) mainE = x;
        if (cin[i] && x < cinW) cinW = x;
      }
      if (mainE < 0 || cinW > 1e8 || cinW <= mainE) fail("Cinderstep jump row y " + y + " has no facing shores");
      const dist = (cinW - mainE - 1) * tile + FOOT_INSET * 2;
      if (dist < best) best = dist;
      measured += 1;
    }
    if (measured !== 14) fail("Cinderstep scan did not cover y304-408");
    if (best > baseDash) fail("Cinderstep jump is " + best + "px, past a normal dash");
  })();
  const plankY = 86 * 16 + 8;
  const plankCx = 87 * 16 + 8;
  for (let x = plankCx - 5; x <= plankCx + 4; x++) {
    if (!G.walkable(x, plankY)) fail("rope plank is not walkable at x " + x);
  }
  if (G.walkable(plankCx - 6, plankY) || G.walkable(plankCx + 6, plankY)) {
    fail("rope plank inset is wider than about 3px");
  }
  if (G.walkable(plankCx - 16, plankY) || G.walkable(plankCx + 16, plankY)) {
    fail("rope bridge is walkable beside the planks");
  }
  function crossBridge(startX, startY, nx, ny, label) {
    const play = G.fresh();
    play.mode = "play";
    play.player.x = startX;
    play.player.y = startY;
    play.player.fx = nx;
    play.player.fy = ny;
    G.state = play;
    const prevMove = G.readMove;
    G.readMove = function () { return { x: nx, y: ny }; };
    let steps = 0;
    while (steps < 120) {
      G.updatePlayer(1 / 60);
      steps += 1;
      if (ny > 0 && play.player.y > plankY) break;
      if (ny < 0 && play.player.y < plankY) break;
    }
    G.readMove = prevMove;
    if (Math.abs(play.player.x - plankCx) > 5) {
      fail(label + " missed the rope centre at " + play.player.x.toFixed(1) + "," + play.player.y.toFixed(1));
    }
  }
  const aim15 = Math.sin(15 * Math.PI / 180);
  const aim15c = Math.cos(15 * Math.PI / 180);
  crossBridge(plankCx + 12, 83 * 16 - 28, aim15, aim15c, "north mouth +15deg");
  crossBridge(plankCx - 12, 83 * 16 - 28, -aim15, aim15c, "north mouth -15deg");
  crossBridge(plankCx, 83 * 16 - 28, 0, 1, "north mouth straight");
  crossBridge(plankCx + 12, 89 * 16 + 28, aim15, -aim15c, "south mouth +15deg");
  crossBridge(plankCx - 12, 89 * 16 + 28, -aim15, -aim15c, "south mouth -15deg");
  const scarStair = [];
  (function collectScar(layers) {
    for (const layer of layers) {
      if (layer.type === "group") collectScar(layer.layers || []);
      else if (layer.type === "tilelayer" && layer.name && (layer.name.indexOf("cliff") >= 0 || layer.name.indexOf("shadow") >= 0)) scarStair.push(layer.data);
    }
  })(doc.layers);
  let scarStone = 0;
  let scarAsh = 0;
  for (let y = 44; y <= 52; y++) {
    for (let x = 118; x <= 120; x++) {
      const i = y * map.w + x;
      let name = "";
      for (let layer = scarStair.length - 1; layer >= 0 && !name; layer--) {
        const gid = scarStair[layer][i] & 0x1fffffff;
        if (gid && gidName.get(gid)) name = gidName.get(gid).name;
      }
      if (!name) continue;
      if (name.indexOf("stair_") === 0) scarStone += 1;
      if (name.indexOf("bas_") === 0 || name.indexOf("ash_") === 0) scarAsh += 1;
    }
  }
  if (scarStone) fail("Scar stair still uses meadow stone (" + scarStone + " tiles)");
  if (scarAsh < 6) fail("Scar stair is missing volcano basalt/ash tiles (" + scarAsh + ")");
  let stairCol = -1;
  let cheekOpen = 0;
  for (let y = 46; y <= 50; y++) {
    for (let x = 110; x < 130; x++) {
      if (!map.stair[y * map.w + x]) continue;
      if (stairCol < 0) stairCol = x;
      if (x !== 118) fail("Scar step is at x " + x + ", approved is 118");
      const left = y * map.w + x - 1;
      const right = y * map.w + x + 1;
      if (y > 46 && (!map.blocked[left] || !map.blocked[right] || map.stair[left] || map.stair[right])) cheekOpen += 1;
    }
  }
  if (stairCol !== 118) fail("Scar step column is " + stairCol);
  if (cheekOpen) fail("Scar stair cheeks are walkable");
  const hookApproved = JSON.parse(fs.readFileSync("tools/ehmap/hook-approved.json", "utf8"));
  const layerData = new Map();
  (function indexLayers(layers) {
    for (const layer of layers) {
      if (layer.type === "group") indexLayers(layer.layers || []);
      else if (layer.type === "tilelayer") layerData.set(layer.name, layer.data);
    }
  })(doc.layers);
  for (const cell of hookApproved.cells) {
    const data = layerData.get(cell.layer);
    const xx = cell.x + hookApproved.dx;
    const yy = cell.y + hookApproved.dy;
    const gid = data[yy * map.w + xx] & 0x1fffffff;
    const got = gid && gidName.get(gid) ? gidName.get(gid).name : ".";
    if (got !== cell.tile) fail("hook ledge " + cell.layer + " at " + xx + "," + yy + " is " + got + ", approved " + cell.tile);
  }
  const ashSaved = JSON.parse(fs.readFileSync("tools/ehmap/ashpatch-approved.json", "utf8"));
  const ashWant = new Map();
  for (const cell of ashSaved.cells) {
    let x = cell.x;
    let y = cell.y;
    for (const move of ashSaved.moves || []) {
      if (x >= move.x0 && x < move.x1 && y >= move.y0 && y < move.y1) {
        x += move.dx;
        y += move.dy;
        break;
      }
    }
    if (!ashWant.has(cell.layer)) ashWant.set(cell.layer, new Map());
    ashWant.get(cell.layer).set(x + "," + y, cell.tile);
  }
  for (const [name, cells] of ashWant) {
    const ashData = layerData.get(name);
    if (!ashData) fail("map is missing " + name);
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        const gid = ashData[y * map.w + x] & 0x1fffffff;
        const got = gid && gidName.get(gid) ? gidName.get(gid).name : ".";
        const want = cells.get(x + "," + y) || ".";
        if (got !== want) fail(name + " at " + x + "," + y + " is " + got + ", approved " + want);
      }
    }
  }
  function structureProp(prop) {
    const k = prop.kind || "";
    if (k.indexOf("fence") === 0) return true;
    return k === "cottage" || k === "stones" || k === "airship" || k === "stake" || k === "hut" || k === "stall";
  }
  for (let p = 0; p < G.PROPS.length; p++) {
    const prop = G.PROPS[p];
    if (structureProp(prop)) continue;
    if (map.stairMouth(prop.x, prop.y)) fail(prop.kind + " sits on a stair or its apron at " + prop.x + "," + prop.y);
    if (map.onAsh(prop.x, prop.y)) fail(prop.kind + " sits on ash at " + prop.x + "," + prop.y);
    if (map.onPath(prop.x, prop.y)) fail(prop.kind + " sits on a path at " + prop.x + "," + prop.y);
  }
  const stumpAt = [[1912, 808], [1878, 666], [1722, 938]];
  for (let s = 0; s < stumpAt.length; s++) {
    for (let p = 0; p < G.PROPS.length; p++) {
      const prop = G.PROPS[p];
      if (Math.abs(prop.x - stumpAt[s][0]) < 8 && Math.abs(prop.y - stumpAt[s][1]) < 8) {
        fail(prop.kind + " stayed at " + stumpAt[s][0] + "," + stumpAt[s][1]);
      }
    }
  }
  const nameAt = [
    [68 * 16, 18 * 16, "Maren's Cottage"],
    [101 * 16, 13 * 16, "Lamp Hill"],
    [118 * 16, 50 * 16, "The Scar"],
    [97 * 16, 95 * 16, "Vane's Perch"],
    [53 * 16, 65 * 16, "The Waking Stones"],
    [8 * 16, 41 * 16, "Whisper Hollow"],
    [87 * 16 + 8, 86 * 16, "The Rope Bridge"],
    [120 * 16, 18 * 16, "The Broken Span"],
    [88 * 16, 74 * 16, "The Dock Trail"],
    [30 * 16, 43 * 16, "The West Ledge"]
  ];
  for (const spot of nameAt) {
    const zone = G.zoneAt(spot[0], spot[1]);
    if (!zone || zone.name !== spot[2]) fail("zone at " + spot[0] + "," + spot[1] + " is " + (zone && zone.name) + ", main says " + spot[2]);
  }
  const badProp = [770, 522, 1819, 759, 1418, 447, 1544, 445, 2000, 768, 1577, 325, 1442, 435, 1737, 426, 809, 504, 1690, 375, 1200, 799];
  for (let i = 0; i < G.PROPS.length; i++) {
    const prop = G.PROPS[i];
    if ((prop.kind === "tuft" || prop.kind === "flower" || prop.kind === "bush" || prop.kind === "stump" || prop.kind === "log" || prop.kind === "tree" || prop.kind === "rock") && map.badFooting(prop.x, prop.y)) {
      fail(prop.kind + " still sits on bad footing at " + prop.x + "," + prop.y);
    }
  }
  let pathFlower = false;
  for (let p = 0; p < G.PROPS.length; p++) {
    const prop = G.PROPS[p];
    if (prop.kind === "flower" && Math.abs(prop.x - 1200) < 3 && Math.abs(prop.y - 799) < 3) pathFlower = true;
  }
  if (pathFlower) fail("decor flower stayed on the path at 1200,799");
  const keptProps = G.PROPS;
  const keptIsland = G.ISLANDS && G.ISLANDS.emberhold && G.ISLANDS.emberhold.props;
  G.PROPS = [{ kind: "flower", x: 1200, y: 799, c: "#ffd0e8" }, { kind: "flower", x: wake.x, y: wake.y, c: "#ffe08a" }];
  G.nudgeProps(map, null);
  if (G.PROPS.some((prop) => prop.kind === "flower" && Math.abs(prop.x - 1200) < 2 && Math.abs(prop.y - 799) < 2)) {
    fail("decor placer kept a flower on a path cell");
  }
  if (!G.PROPS.some((prop) => prop.kind === "flower" && Math.abs(prop.x - wake.x) < 2)) {
    fail("decor placer rejected a flower on open grass");
  }
  G.PROPS = keptProps;
  if (G.ISLANDS && G.ISLANDS.emberhold) G.ISLANDS.emberhold.props = keptIsland;
  for (let i = 0; i < badProp.length; i += 2) {
    for (let p = 0; p < G.PROPS.length; p++) {
      const prop = G.PROPS[p];
      if (Math.abs(prop.x - badProp[i]) < 2 && Math.abs(prop.y - badProp[i + 1]) < 2 && map.badFooting(prop.x, prop.y)) {
        fail("prop stayed on a cliff or path at " + badProp[i] + "," + badProp[i + 1]);
      }
    }
  }
  const play = G.fresh();
  play.mode = "play";
  G.state = play;
  const saves = [[2200, 120], [2040, 580], [2306, 850], [1586, 82], [1114, 182], [2012, 772]];
  for (let y = 0; y < map.h * 16; y += 16) {
    for (let x = 0; x < map.w * 16; x += 16) {
      G.worldSource = "code";
      if (G.walkable(x, y)) saves.push([x, y]);
      G.worldSource = "tiles";
    }
  }
  function landedHome(pt, reach) {
    play.player.shardstep = reach > baseDash;
    play.flags.shardstep = play.player.shardstep;
    const spot = G.snapToWalkable(pt[0], pt[1]);
    if (!G.walkable(spot.x, spot.y)) fail("snap left the hero unwalkable at " + pt[0] + "," + pt[1]);
    return spot;
  }
  const stay = [[2200, 120]];
  for (const pt of stay) {
    play.player.shardstep = false;
    play.flags.shardstep = false;
    const spot = landedHome(pt, baseDash);
    if (Math.hypot(spot.x - pt[0], spot.y - pt[1]) > 24) fail("a base-dash island save moved off " + pt[0] + "," + pt[1]);
  }
  play.player.shardstep = false;
  play.flags.shardstep = false;
  const hookSave = landedHome([2040, 580], baseDash);
  if (Math.hypot(hookSave.x - 2040, hookSave.y - 580) > 24) {
    fail("hook ledge save left the approved lawn at " + hookSave.x + "," + hookSave.y);
  }
  play.player.shardstep = false;
  play.flags.shardstep = false;
  const trapped = landedHome([2306, 850], baseDash);
  if (Math.hypot(trapped.x - 2306, trapped.y - 850) < 80) fail("Shardstep ledge save stayed without Shardstep");
  play.player.shardstep = true;
  play.flags.shardstep = true;
  const freed = landedHome([2306, 850], shardDash);
  if (Math.hypot(freed.x - 2306, freed.y - 850) > 24) fail("Shardstep ledge save moved even with Shardstep");
  let checked = 0;
  for (const pt of saves) {
    for (const plus of [false, true]) {
      play.player.shardstep = plus;
      play.flags.shardstep = plus;
      const spot = G.snapToWalkable(pt[0], pt[1]);
      if (!G.walkable(spot.x, spot.y)) fail("old save snap is blocked");
      const again = G.snapToWalkable(spot.x, spot.y);
      if (again.x !== spot.x || again.y !== spot.y) fail("old save snap did not settle");
      checked += 1;
    }
  }
  const keptState = G.state;
  const occupied = G.fresh();
  occupied.mode = "play";
  occupied.enemies = [];
  occupied.player.shardstep = true;
  occupied.flags.shardstep = true;
  occupied.encounterGrace = 100;
  G.state = occupied;
  G.mountIsland("emberhold");
  G.tileMap = map;
  G.worldSource = "tiles";
  G.islandId = "emberhold";
  runKenmiProps(G, map, occupied);
  [[1989, 656, 0.117, -0.993], [2035, 656, -0.247, -0.969]].forEach((row) => {
    occupied.player.x = row[0];
    occupied.player.y = row[1];
    occupied.player.px = row[0];
    occupied.player.py = row[1];
    occupied.player.safeX = row[0];
    occupied.player.safeY = row[1];
    occupied.player.fx = row[2];
    occupied.player.fy = row[3];
    occupied.player.dashCd = 0;
    occupied.player.dashT = 0;
    occupied.player.hp = 40;
    occupied.player.maxHp = 40;
    occupied.player.iFrames = 0;
    occupied.player.fall = 0;
    occupied.player.grappleT = 0;
    occupied.player.hx = 0;
    occupied.player.hy = 0;
    occupied.ghosts = [];
    occupied.particles = [];
    if (!G.walkable(row[0], row[1])) fail("occupied dash start is sky " + row[0] + "," + row[1]);
    if (!G.startDash(occupied.player)) fail("occupied dash did not start");
    let steps = 0;
    while (occupied.player.dashT > 0 && steps < 30) {
      G.updatePlayer(0.02);
      steps += 1;
    }
    let later = 0;
    for (later = 0; later < 40; later++) G.updatePlayer(0.02);
    if (occupied.player.hp !== 40) fail("occupied dash rescued for " + (40 - occupied.player.hp) + " from " + row[0] + "," + row[1]);
    if (!G.walkable(occupied.player.x, occupied.player.y) || (G.vaultSealedAt && G.vaultSealedAt(occupied.player.x, occupied.player.y))) {
      fail("occupied dash stopped in the sky at " + occupied.player.x.toFixed(0) + "," + occupied.player.y.toFixed(0));
    }
    const moved = G.dist(occupied.player.x, occupied.player.y, row[0], row[1]);
    const cap = (occupied.player.dashReach || G.DASH_REACH_PLUS) + 1;
    if (moved > cap) fail("occupied dash moved " + moved.toFixed(0) + "px, reach is " + cap.toFixed(0));
    if (moved < 90) fail("hook-forward dash stopped short at " + moved.toFixed(0) + "px");
    if (G.dashInside(occupied.player.x, occupied.player.y)) fail("hook-forward dash ended inside a solid");
  });
  const hookPost = (G.HOOKS || []).find((hook) => hook.id === "hook-ledge");
  if (!hookPost) fail("hook post missing");
  const fpsEnds = [];
  [1 / 20, 1 / 30, 1 / 60].forEach((dt) => {
    const aimX = hookPost.x - 1989;
    const aimY = hookPost.y - 656;
    const aim = Math.hypot(aimX, aimY);
    occupied.player.shardstep = true;
    occupied.flags.shardstep = true;
    occupied.upgrades = {};
    occupied.player.x = 1989;
    occupied.player.y = 656;
    occupied.player.px = 1989;
    occupied.player.py = 656;
    occupied.player.safeX = 1989;
    occupied.player.safeY = 656;
    occupied.player.fx = aimX / aim;
    occupied.player.fy = aimY / aim;
    occupied.player.dashCd = 0;
    occupied.player.dashT = 0;
    occupied.player.hp = 40;
    occupied.player.iFrames = 0;
    occupied.player.fall = 0;
    occupied.player.grappleT = 0;
    occupied.player.hx = 0;
    occupied.player.hy = 0;
    occupied.ghosts = [];
    occupied.particles = [];
    if (!G.startDash(occupied.player)) fail("hook-forward dash did not start");
    let n = 0;
    while (occupied.player.dashT > 0 && n < 40) {
      G.updatePlayer(dt);
      n += 1;
    }
    const gone = G.dist(occupied.player.x, occupied.player.y, 1989, 656);
    if (gone > G.DASH_REACH_PLUS + 1) fail("hook-forward moved " + gone.toFixed(1) + "px");
    if (gone < 100) fail("hook-forward missed the ledge (" + gone.toFixed(1) + "px)");
    if (!G.dashLegal(occupied.player.x, occupied.player.y)) fail("hook-forward ended illegal");
    fpsEnds.push(occupied.player.x.toFixed(2) + "," + occupied.player.y.toFixed(2));
  });
  if (fpsEnds[0] !== fpsEnds[1] || fpsEnds[1] !== fpsEnds[2]) {
    fail("hook-forward changed with the frame rate " + fpsEnds.join(" "));
  }
  const rateEnds = [];
  [1 / 20, 1 / 60, 1 / 120, 1 / 240].forEach((dt) => {
    occupied.player.shardstep = true;
    occupied.flags.shardstep = true;
    occupied.upgrades = {};
    occupied.player.x = 1832;
    occupied.player.y = 553;
    occupied.player.px = 1832;
    occupied.player.py = 553;
    occupied.player.safeX = 1832;
    occupied.player.safeY = 553;
    occupied.player.fx = 1;
    occupied.player.fy = 0;
    occupied.player.dashCd = 0;
    occupied.player.dashT = 0;
    occupied.player.hp = 40;
    occupied.player.iFrames = 0;
    occupied.player.fall = 0;
    occupied.player.grappleT = 0;
    occupied.player.hx = 0;
    occupied.player.hy = 0;
    occupied.ghosts = [];
    occupied.particles = [];
    if (!G.walkable(1832, 553)) fail("rate dash start is sky");
    if (!G.startDash(occupied.player)) fail("rate dash did not start");
    let n = 0;
    while (occupied.player.dashT > 0 && n < 80) {
      G.updatePlayer(dt);
      n += 1;
    }
    rateEnds.push(occupied.player.x.toFixed(2) + "," + occupied.player.y.toFixed(2));
  });
  occupied.player.shardstep = true;
  occupied.flags.shardstep = true;
  occupied.upgrades = {};
  occupied.player.x = 1832;
  occupied.player.y = 553;
  occupied.player.px = 1832;
  occupied.player.py = 553;
  occupied.player.safeX = 1832;
  occupied.player.safeY = 553;
  occupied.player.fx = 1;
  occupied.player.fy = 0;
  occupied.player.dashCd = 0;
  occupied.player.dashT = 0;
  occupied.player.hp = 40;
  occupied.player.iFrames = 0;
  occupied.player.fall = 0;
  occupied.player.grappleT = 0;
  occupied.player.hx = 0;
  occupied.player.hy = 0;
  occupied.ghosts = [];
  occupied.particles = [];
  if (!G.startDash(occupied.player)) fail("uneven rate dash did not start");
  [0.003, 0.02, 0.001, 0.011, 0.04, 0.008, 0.09].forEach((dt) => {
    if (occupied.player.dashT > 0) G.updatePlayer(dt);
  });
  rateEnds.push(occupied.player.x.toFixed(2) + "," + occupied.player.y.toFixed(2));
  if (rateEnds.some((end) => end !== rateEnds[0])) fail("Shardstep from 1832,553 changed with the frame rate " + rateEnds.join(" "));
  [[1088, 360, 1088, 288, "npc"], [G.LAMP.x, G.LAMP.y + 80, G.LAMP.x, G.LAMP.y, "lamp"], [1856, 528, 1856, 448, "post"]].forEach((row) => {
    occupied.player.shardstep = true;
    occupied.flags.shardstep = true;
    occupied.upgrades = {};
    occupied.player.x = row[0];
    occupied.player.y = row[1];
    occupied.player.px = row[0];
    occupied.player.py = row[1];
    occupied.player.safeX = row[0];
    occupied.player.safeY = row[1];
    occupied.player.fx = 0;
    occupied.player.fy = -1;
    occupied.player.dashCd = 0;
    occupied.player.dashT = 0;
    occupied.player.hp = 40;
    occupied.player.iFrames = 0;
    occupied.player.fall = 0;
    occupied.player.grappleT = 0;
    occupied.player.hx = 0;
    occupied.player.hy = 0;
    occupied.ghosts = [];
    occupied.particles = [];
    if (!G.walkable(row[0], row[1])) fail(row[4] + " tunnel start is sky");
    if (!G.startDash(occupied.player)) fail(row[4] + " tunnel dash did not start");
    let n = 0;
    while (occupied.player.dashT > 0 && n < 40) {
      G.updatePlayer(1 / 20);
      n += 1;
    }
    if (G.dashInside(occupied.player.x, occupied.player.y)) fail(row[4] + " dash ended inside a solid");
    if (occupied.player.y < row[3]) fail(row[4] + " dash tunnelled through at 20fps");
    const gone = G.dist(occupied.player.x, occupied.player.y, row[0], row[1]);
    if (gone > G.DASH_REACH_PLUS + 1) fail(row[4] + " dash exceeded its reach");
  });
  const hollowAng = 160 * Math.PI / 180;
  occupied.player.shardstep = false;
  occupied.flags.shardstep = false;
  occupied.upgrades = {};
  occupied.player.x = 241;
  occupied.player.y = 612.6;
  occupied.player.px = 241;
  occupied.player.py = 612.6;
  occupied.player.safeX = 241;
  occupied.player.safeY = 612.6;
  occupied.player.fx = Math.cos(hollowAng);
  occupied.player.fy = Math.sin(hollowAng);
  occupied.player.dashCd = 0;
  occupied.player.dashT = 0;
  occupied.player.hp = 40;
  occupied.player.iFrames = 0;
  occupied.player.fall = 0;
  occupied.player.grappleT = 0;
  occupied.player.hx = 0;
  occupied.player.hy = 0;
  if (!G.walkable(241, 612.6)) fail("hollow dash start is sky");
  if (!G.startDash(occupied.player)) fail("hollow dash did not start");
  let hollowSteps = 0;
  while (occupied.player.dashT > 0 && hollowSteps < 30) {
    G.updatePlayer(0.02);
    hollowSteps += 1;
  }
  const hollowMoved = G.dist(occupied.player.x, occupied.player.y, 241, 612.6);
  if (hollowMoved > G.DASH_REACH + 1) fail("base dash past the hollow NPC moved " + hollowMoved.toFixed(0) + "px");
  if (!G.walkable(occupied.player.x, occupied.player.y)) fail("hollow dash ended off the ground");
  const reachOf = { base: G.DASH_REACH, long: G.DASH_REACH * G.LONGSTEP, plus: G.DASH_REACH_PLUS };
  let sampled = 0;
  for (const mode of ["base", "long", "plus"]) {
    occupied.player.shardstep = mode === "plus";
    occupied.flags.shardstep = mode === "plus";
    occupied.upgrades = mode === "long" ? { longstep: true } : {};
    for (let y = 8; y < map.h * 16; y += 96) {
      for (let x = 8; x < map.w * 16; x += 96) {
        if (!G.dashLegal(x, y)) continue;
        for (let a = 0; a < 8; a++) {
          const ang = a * Math.PI / 4;
          occupied.player.x = x;
          occupied.player.y = y;
          occupied.player.px = x;
          occupied.player.py = y;
          occupied.player.safeX = x;
          occupied.player.safeY = y;
          occupied.player.fx = Math.cos(ang);
          occupied.player.fy = Math.sin(ang);
          occupied.player.dashCd = 0;
          occupied.player.dashT = 0;
          occupied.player.hp = 40;
          occupied.player.iFrames = 0;
          occupied.player.fall = 0;
          occupied.player.grappleT = 0;
          occupied.player.hx = 0;
          occupied.player.hy = 0;
          occupied.ghosts = [];
          occupied.particles = [];
          if (!G.startDash(occupied.player)) fail("sample dash did not start");
          let n = 0;
          while (occupied.player.dashT > 0 && n < 12) {
            G.updatePlayer(0.02);
            n += 1;
          }
          const gone = G.dist(occupied.player.x, occupied.player.y, x, y);
          // DashForgiveness may stretch a dash over a gap it already crosses
          // from the lip, by at most edgeSlackPx. Nothing else goes farther.
          const stretched = Math.max(reachOf[mode], occupied.player.dashReach || 0);
          if (stretched > reachOf[mode] + G.FieldFeelData.dash.edgeSlackPx + 0.5) {
            fail(mode + " dash stretched to " + stretched.toFixed(1) + "px from " + x + "," + y);
          }
          const allowed = stretched + 1;
          if (gone > allowed) {
            fail(mode + " dash moved " + gone.toFixed(1) + "px from " + x + "," + y + " (reach " + allowed + ")");
          }
          if (!G.dashLegal(occupied.player.x, occupied.player.y)) {
            fail(mode + " dash ended illegal at " + occupied.player.x.toFixed(0) + "," + occupied.player.y.toFixed(0));
          }
          sampled += 1;
        }
      }
    }
  }
  if (sampled < 100) fail("dash reach sample was too small (" + sampled + ")");
  // Edge forgiveness opens no new route: whenever a dash is stretched, a
  // plain dash (no stretch) from the near lip on the same line must land on
  // the same far ground. The starts below are the ones that reached a new
  // place when the stretch ignored the gap width (scan, v0.4.43): the
  // Shardstep ledge on Long Step and the rope-bridge gap at Vane's Perch.
  const lipRow = G.FieldFeelData.dash;
  const runFrom = (x, y, fx, fy, mode, slack) => {
    const keep = lipRow.edgeSlackPx;
    lipRow.edgeSlackPx = slack;
    occupied.player.shardstep = mode === "plus";
    occupied.flags.shardstep = mode === "plus";
    occupied.upgrades = mode === "long" ? { longstep: true } : {};
    Object.assign(occupied.player, { x, y, px: x, py: y, safeX: x, safeY: y, fx, fy,
      dashCd: 0, dashT: 0, fall: 0, grappleT: 0, hx: 0, hy: 0, iFrames: 0, hp: 40 });
    occupied.ghosts = [];
    occupied.particles = [];
    const started = G.startDash(occupied.player);
    const usedReach = occupied.player.dashReach;
    let n = 0;
    while (started && occupied.player.dashT > 0 && n < 20) {
      G.updatePlayer(0.02);
      n += 1;
    }
    lipRow.edgeSlackPx = keep;
    return started ? { x: occupied.player.x, y: occupied.player.y, reach: usedReach } : null;
  };
  const checkNoNewRoute = (label, x, y, fx, fy, mode) => {
    const got = runFrom(x, y, fx, fy, mode, lipRow.edgeSlackPx);
    if (!got) fail("no-new-route dash did not start: " + label);
    if (!(got.reach > reachOf[mode] + 0.5)) return false;
    let e = 0;
    while (e < 400 && G.dashLegal(x + fx * (e + 1), y + fy * (e + 1))) e += 1;
    const sx = x + fx * e;
    const sy = y + fy * e;
    const plain = runFrom(sx, sy, fx, fy, mode, 0);
    // The plain lip dash must get at least as far along the line as the
    // stretched one landed, so the stretch reached ground it already could.
    const gotFar = (got.x - x) * fx + (got.y - y) * fy;
    const plainFar = plain ? (plain.x - x) * fx + (plain.y - y) * fy : -1;
    if (!plain || plainFar < gotFar - lipRow.landInsetPx - 1) {
      fail("edge forgiveness opened a new route: " + label + " (stretched to " + got.reach.toFixed(1) + ", plain from the lip lands " +
        (plain ? plain.x.toFixed(0) + "," + plain.y.toFixed(0) : "nowhere") + ", stretched lands " + got.x.toFixed(0) + "," + got.y.toFixed(0) + ")");
    }
    return true;
  };
  let stretchedChecks = 0;
  for (const [label, x, y, a, mode] of [
    ["scar to the Shardstep ledge", 2132, 968, 0, "long"],
    ["hill to the hook ledge", 1868, 500, 0, "long"],
    ["dock to Vane's Perch", 1328, 1304, 4, "long"],
    ["Vane's Perch to the dock", 1328, 1436, 12, "base"]
  ]) {
    if (!G.dashLegal(x, y)) fail("no-new-route start is not ground: " + label);
    if (checkNoNewRoute(label, x, y, Math.cos(a * Math.PI / 8), Math.sin(a * Math.PI / 8), mode)) stretchedChecks += 1;
  }
  for (const mode of ["base", "long", "plus"]) {
    for (let y = 8; y < map.h * 16; y += 48) {
      for (let x = 8; x < map.w * 16; x += 48) {
        if (!G.dashLegal(x, y)) continue;
        for (let a = 0; a < 16; a++) {
          if (checkNoNewRoute(mode + " " + x + "," + y + " a" + a, x, y, Math.cos(a * Math.PI / 8), Math.sin(a * Math.PI / 8), mode)) stretchedChecks += 1;
        }
      }
    }
  }
  if (stretchedChecks < 5) fail("edge forgiveness sample found only " + stretchedChecks + " stretched dashes");
  console.log("edge forgiveness: " + stretchedChecks + " stretched dashes, each already crossable from the lip");
  // The teach gap in the tile world: the broken span east of the lamp.
  {
    const ty = 280;
    let edge = 1900;
    while (G.dashLegal(edge + 1, ty) && edge < 2100) edge += 1;
    let lip = edge + 1;
    while (!G.dashLegal(lip, ty) && lip < edge + 200) lip += 1;
    const reach = G.DASH_REACH;
    if (!(lip - edge > 40 && lip - edge < reach)) fail("tile span gap is " + (lip - edge) + "px, not a base-dash gap");
    const tryFrom = (x0) => {
      occupied.player.shardstep = false;
      occupied.flags.shardstep = false;
      occupied.upgrades = {};
      Object.assign(occupied.player, { x: x0, y: ty, px: x0, py: ty, safeX: x0, safeY: ty, fx: 1, fy: 0,
        dashCd: 0, dashT: 0, fall: 0, grappleT: 0, hx: 0, hy: 0, iFrames: 0, hp: 40 });
      if (!G.startDash(occupied.player)) return null;
      let n = 0;
      while (occupied.player.dashT > 0 && n < 20) {
        G.updatePlayer(0.02);
        n += 1;
      }
      return occupied.player.x;
    };
    const early = lip - reach - 12;
    const landed = tryFrom(early);
    if (!(landed >= lip)) fail("tile span: a 12px-early dash tap did not cross (" + landed + ", lip " + lip + ")");
    if (occupied.player.hp !== 40) fail("tile span: the early dash cost heart");
    const row = G.FieldFeelData.dash;
    const keepSlack = row.edgeSlackPx;
    row.edgeSlackPx = 0;
    const plain = tryFrom(early);
    row.edgeSlackPx = keepSlack;
    if (!(plain < edge + 1)) fail("tile span: the early dash crossed without edge forgiveness, so the test proves nothing");
    if (!G.walkable(plain, ty) || occupied.player.hp !== 40) fail("tile span: a short dash did not settle safely on the near lip");
    console.log("tile span gap " + (lip - edge) + "px: early tap from " + early + " lands " + landed.toFixed(0) + ", plain lands " + plain.toFixed(0));
  }
  runGuidanceLampChecks(G, occupied);
  G.state = keptState;
  G.worldSource = "";
  G.tileMap = null;
  if (before && G.walkable(0, 20) !== meadow) fail("leaving the tile world changed the code walk");
  console.log("ground checks ok, markers " + map.markers.length + ", walked " + reach.length + ", gaps " + gapReport.join(", ") + ", old saves " + checked);
}

function installChoiceDom(context) {
  function makeEl(tag) {
    const classes = new Set();
    const el = {
      tagName: String(tag || "").toUpperCase(),
      children: [],
      parentNode: null,
      style: {},
      textContent: "",
      id: "",
      alt: "",
      type: "",
      naturalWidth: 0,
      onload: null,
      onerror: null,
      _src: "",
      _listeners: {},
      attributes: {},
      classList: null,
      setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === "id") this.id = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const at = this.children.indexOf(child);
        if (at >= 0) this.children.splice(at, 1);
        if (child) child.parentNode = null;
        return child;
      },
      addEventListener(type, fn) {
        if (!this._listeners[type]) this._listeners[type] = [];
        this._listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        const list = this._listeners[type] || [];
        const at = list.indexOf(fn);
        if (at >= 0) list.splice(at, 1);
      },
      dispatchEvent(ev) {
        const list = (this._listeners[ev.type] || []).slice();
        list.forEach((fn) => fn(ev));
        return true;
      },
      focus() {}
    };
    el.classList = {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
      toggle(name, on) {
        const force = arguments.length > 1 ? !!on : !classes.has(name);
        if (force) classes.add(name);
        else classes.delete(name);
      }
    };
    Object.defineProperty(el, "className", {
      get() { return Array.from(classes).join(" "); },
      set(value) {
        classes.clear();
        String(value || "").split(/\s+/).filter(Boolean).forEach((name) => classes.add(name));
      }
    });
    Object.defineProperty(el, "src", {
      get() { return el._src; },
      set(value) {
        el._src = String(value);
        el.naturalWidth = 0;
        if (typeof el.onerror === "function") el.onerror();
      }
    });
    return el;
  }

  function matches(el, sel) {
    if (sel.charAt(0) === ".") return el.classList.contains(sel.slice(1));
    if (sel.charAt(0) === "#") return el.id === sel.slice(1);
    return el.tagName === sel.toUpperCase();
  }

  function walk(el, sel, out) {
    el.children.forEach((child) => {
      if (matches(child, sel)) out.push(child);
      walk(child, sel, out);
    });
  }

  function findId(el, id) {
    if (el.id === id) return el;
    for (let i = 0; i < el.children.length; i++) {
      const hit = findId(el.children[i], id);
      if (hit) return hit;
    }
    return null;
  }

  const body = makeEl("body");
  const head = makeEl("head");
  const docListeners = {};
  context.document = {
    body,
    head,
    createElement: makeEl,
    getElementById(id) {
      return findId(body, id) || findId(head, id);
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners[type] || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    dispatchEvent(ev) {
      (docListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
      return true;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      walk(head, sel, out);
      walk(body, sel, out);
      return out;
    }
  };

  const winListeners = {};
  context.addEventListener = (type, fn) => {
    if (!winListeners[type]) winListeners[type] = [];
    winListeners[type].push(fn);
  };
  context.removeEventListener = (type, fn) => {
    const list = winListeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
  context.dispatchEvent = (ev) => {
    (winListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  };
}

function assertChoiceInside(name, rect, vw, vh) {
  if (!(rect.w > 0) || !(rect.h > 0)) fail(name + " has no size");
  if (rect.x < -0.01 || rect.y < -0.01 || rect.x + rect.w > vw + 0.01 || rect.y + rect.h > vh + 0.01) {
    fail(name + " leaves " + vw + "x" + vh + " at " + rect.x + "," + rect.y + " " + rect.w + "x" + rect.h);
  }
}

async function runChoiceBoxChecks() {
  const dlgSrc = fs.readFileSync("js/dialogue.js", "utf8");
  const openCount = (dlgSrc.match(/SF\.ChoiceBox\.open\s*\(/g) || []).length;
  if (openCount !== 1) fail("dialogue runner should call ChoiceBox.open once, found " + openCount);
  const boxSrc = fs.readFileSync("js/ui/choice-box.js", "utf8");
  if (/linear-gradient|radial-gradient|conic-gradient|box-shadow|fillRect|fillStyle|strokeStyle|getContext\(|<svg|\barc\(|[\s.]fill\(|[\s.]stroke\(/.test(boxSrc)) {
    fail("ChoiceBox draws panel art");
  }
  if (!boxSrc.includes("prefers-reduced-motion")) fail("ChoiceBox does not mention reduced motion");
  ["assets/ui/choicebox-panel.png", "assets/ui/choice-cursor.png"].forEach((file) => {
    if (!fs.existsSync(file)) fail("missing asset slot " + file);
  });
  const slotsEmpty = ["assets/ui/choicebox-panel.png", "assets/ui/choice-cursor.png"].every((file) => fs.statSync(file).size === 0);

  const choiceCtx = {};
  choiceCtx.window = choiceCtx;
  choiceCtx.console = console;
  installChoiceDom(choiceCtx);
  choiceCtx.innerWidth = 390;
  choiceCtx.innerHeight = 844;
  vm.createContext(choiceCtx);
  [
    "js/content/dialogue/emberhold.js",
    "js/ui/choice-box.js",
    "js/dialogue.js"
  ].forEach((file) => {
    vm.runInContext(fs.readFileSync(file, "utf8"), choiceCtx, { filename: file });
  });
  addGameRoot(choiceCtx);

  const Box = choiceCtx.SF.ChoiceBox;
  [[390, 844], [844, 390]].forEach(([w, h]) => {
    const laid = Box.layout(w, h, 3);
    assertChoiceInside("choice box", laid.box, w, h);
    if (!laid.targets || laid.targets.length !== 3) fail("expected 3 targets at " + w + "x" + h);
    const text = { x: 12, y: h - 110, w: w - 24, h: 72 };
    const cleared = Box.layout(w, h, 3, text);
    assertChoiceInside("choice box beside the line", cleared.box, w, h);
    if (Box.hits(cleared.box, text)) fail("choice box intersects dialogue text at " + w + "x" + h);
    cleared.targets.forEach((target, i) => {
      assertChoiceInside("choice target " + i, target, w, h);
      if (target.w < 44 || target.h < 44) fail("target under 44px at " + w + "x" + h);
      if (Box.hits(target, text)) fail("choice target intersects dialogue text at " + w + "x" + h);
      if (target.x < cleared.box.x || target.y < cleared.box.y ||
        target.x + target.w > cleared.box.x + cleared.box.w + 0.01 ||
        target.y + target.h > cleared.box.y + cleared.box.h + 0.01) {
        fail("target " + i + " is outside the choice box at " + w + "x" + h);
      }
    });
    const withStatus = Box.layout(w, h, 3, text, true);
    const noStatus = Box.layout(w, h, 3, text, false);
    if (withStatus.status.h !== Box.SPEC.statusH) fail("status band not reserved at " + w + "x" + h);
    if (noStatus.status.h !== 0) fail("status band reserved while assets load at " + w + "x" + h);
    if (!(withStatus.box.h - noStatus.box.h >= Box.SPEC.statusH)) {
      fail("loaded layout did not drop the status band at " + w + "x" + h);
    }
    noStatus.targets.forEach((target, i) => {
      if (target.w < 44 || target.h < 44) fail("loaded target under 44px at " + w + "x" + h);
      if (Box.hits(target, text)) fail("loaded target intersects dialogue text at " + w + "x" + h);
    });
  });

  const labels = ["What's the Hush?", "What is this thing in my hand?", "I'll get them."];
  const introChoices = choiceCtx.SF.dialogueNodes["emberhold.maren.intro"].choices.map((choice) => choice.text);
  if (introChoices.join("|") !== labels.join("|")) fail("Maren choice text changed: " + introChoices.join("|"));

  let keyed = null;
  const keyPromise = Box.open({
    choices: labels.map((text, i) => ({ id: "k" + i, text: text })),
    onPick: (id) => { keyed = id; }
  });
  if (!choiceCtx.document.getElementById("sf-choicebox")) fail("ChoiceBox did not open");
  const note = choiceCtx.document.querySelector(".sf-choicebox-note");
  if (!note || note.textContent.indexOf("Empty: choicebox-panel.png") < 0 || note.textContent.indexOf("choice-cursor.png") < 0) {
    fail("empty asset slots were not shown: " + (note && note.textContent));
  }
  if (choiceCtx.document.querySelectorAll("img").length !== 0) fail("a failed slot image was rendered");
  const cssEl = choiceCtx.document.getElementById("sf-choicebox-css");
  if (!cssEl || cssEl.textContent.indexOf("prefers-reduced-motion") < 0) fail("reduced motion css missing");
  if (cssEl.textContent.indexOf("linear-gradient") >= 0) fail("choice css paints a gradient");
  if (cssEl.textContent.indexOf("min-height:" + Box.SPEC.targetH + "px") < 0) fail("css target height drifted");
  if (Box.SPEC.zIndex >= 80) fail("ChoiceBox z-index " + Box.SPEC.zIndex + " is not below the rotate gate");
  if (cssEl.textContent.indexOf("z-index:" + Box.SPEC.zIndex) < 0) fail("choice css z-index drifted");
  choiceCtx.document.dispatchEvent({ type: "keydown", code: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  choiceCtx.document.dispatchEvent({ type: "keydown", code: "Enter", preventDefault() {}, stopPropagation() {} });
  const keyId = await keyPromise;
  if (keyId !== "k1" || keyed !== "k1") fail("keyboard pick returned " + keyId);
  if (choiceCtx.document.getElementById("sf-choicebox")) fail("ChoiceBox stayed open after the key pick");

  choiceCtx.SF.reduceFlash = true;
  choiceCtx.SF.state = { mode: "play", flags: {}, shardsHeld: 0 };
  let branchPromise = null;
  const realOpen = Box.open.bind(Box);
  choiceCtx.SF.ChoiceBox.open = (opts) => {
    branchPromise = realOpen(opts);
    return branchPromise;
  };
  choiceCtx.SF.startDialogue("emberhold.maren.intro");
  let guard = 0;
  while (choiceCtx.SF.state.mode === "dialogue" && choiceCtx.SF.state.dialogue.phase !== "choice" && guard < 24) {
    choiceCtx.SF.state.dialogue.lock = 0;
    choiceCtx.SF.advanceDialogue();
    guard += 1;
  }
  const asking = choiceCtx.SF.state.dialogue;
  if (!asking || asking.phase !== "choice") fail("Maren did not offer choices");
  if (asking.choiceBox !== true) fail("enterChoice did not hand the choices to ChoiceBox");
  const shown = choiceCtx.document.querySelectorAll(".sf-choice-label").map((el) => el.textContent);
  if (shown.join("|") !== labels.join("|")) fail("ChoiceBox labels " + shown.join("|"));
  const root = choiceCtx.document.getElementById("sf-choicebox");
  const portrait = Box.layout(choiceCtx.innerWidth, choiceCtx.innerHeight, 3, null, true);
  if (root.style.width !== portrait.box.w + "px" || root.style.height !== portrait.box.h + "px") {
    fail("portrait box " + root.style.width + " by " + root.style.height);
  }
  choiceCtx.innerWidth = 844;
  choiceCtx.innerHeight = 390;
  choiceCtx.dispatchEvent({ type: "resize" });
  const landscape = Box.layout(844, 390, 3, null, true);
  if (root.style.left !== landscape.box.x + "px" || root.style.top !== landscape.box.y + "px" ||
    root.style.width !== landscape.box.w + "px" || root.style.height !== landscape.box.h + "px") {
    fail("landscape box moved to " + root.style.left + "," + root.style.top + " " + root.style.width + "x" + root.style.height);
  }
  const buttons = choiceCtx.document.querySelectorAll("button");
  if (buttons.length !== 3) fail("expected 3 choice targets, found " + buttons.length);
  buttons[0].dispatchEvent({ type: "pointerdown", preventDefault() {}, stopPropagation() {} });
  const branchId = await branchPromise;
  if (branchId !== "emberhold.maren.ask_hush#0") fail("dialogue pick id " + branchId);
  if (choiceCtx.document.getElementById("sf-choicebox")) fail("ChoiceBox stayed open after the dialogue pick");
  const branched = choiceCtx.SF.state.dialogue;
  const hush = choiceCtx.SF.dialogueNodes["emberhold.maren.ask_hush"];
  if (!branched || branched.id !== "emberhold.maren.ask_hush") fail("dialogue did not branch to the Hush");
  if (branched.full !== hush.lines[0]) fail("branch line was not Maren's existing Hush line");
  if (choiceCtx.SF.state.flags.asked_maren !== "hush") fail("asked_maren was not set");

  const uiSrc = fs.readFileSync("js/ui.js", "utf8");
  if ((uiSrc.match(/SF\.ChoiceBox\.sync/g) || []).length < 3) {
    fail("ChoiceBox.sync is missing from a mode-change point in ui.js");
  }
  if (!dlgSrc.includes("s.dialogue.choiceBox) return")) {
    fail("old dialogue key handler does not stand aside while ChoiceBox is open");
  }

  function buttonLabel(button) {
    if (!button) return "";
    const kids = button.children || [];
    for (let i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains("sf-choice-label")) return kids[i].textContent;
    }
    return button.textContent || "";
  }

  function highlightedLabel() {
    const buttons = choiceCtx.document.querySelectorAll("button");
    for (let i = 0; i < buttons.length; i++) {
      if (buttons[i].classList && buttons[i].classList.contains("is-on") && buttons[i].parentNode && buttons[i].parentNode.id === "sf-choicebox") {
        return buttonLabel(buttons[i]);
      }
    }
    return "";
  }

  function openMarenChoices() {
    choiceCtx.SF.reduceFlash = true;
    choiceCtx.SF.state = { mode: "play", flags: {}, shardsHeld: 0 };
    choiceCtx.SF.syncUI = function () { choiceCtx.SF.ChoiceBox.sync(); };
    choiceCtx.SF.startDialogue("emberhold.maren.intro");
    let steps = 0;
    while (choiceCtx.SF.state.mode === "dialogue" && choiceCtx.SF.state.dialogue.phase !== "choice" && steps < 24) {
      choiceCtx.SF.state.dialogue.lock = 0;
      choiceCtx.SF.advanceDialogue();
      steps += 1;
    }
    if (!choiceCtx.SF.state.dialogue || choiceCtx.SF.state.dialogue.phase !== "choice") fail("Maren did not offer choices for F1/F2");
    if (choiceCtx.SF.state.dialogue.choiceBox !== true) fail("enterChoice did not hand off for F1/F2");
    if (!Box.isOpen()) fail("ChoiceBox was not open for F1/F2");
  }

  function sendKey(code) {
    choiceCtx.document.dispatchEvent({ type: "keydown", code: code, preventDefault() {}, stopPropagation() {} });
  }

  // F2: keyboard — old moveChoice stands aside; the highlighted row is the one picked.
  openMarenChoices();
  let oldMoves = 0;
  const realMove = choiceCtx.SF.moveChoice.bind(choiceCtx.SF);
  choiceCtx.SF.moveChoice = function (dir) {
    oldMoves += 1;
    return realMove(dir);
  };
  sendKey("ArrowDown");
  if (oldMoves !== 0) fail("old moveChoice ran while ChoiceBox was open");
  if (Box.index() !== 1) fail("keyboard highlight was " + Box.index());
  if (choiceCtx.SF.state.dialogue.choiceIndex !== 1) fail("keyboard did not keep dialogue.choiceIndex on the highlight");
  if (highlightedLabel() !== "What is this thing in my hand?") {
    fail("keyboard highlight was not on the second row: " + JSON.stringify(highlightedLabel()));
  }
  sendKey("Enter");
  if (!choiceCtx.SF.state.dialogue || choiceCtx.SF.state.dialogue.id !== "emberhold.maren.ask_hand") {
    fail("keyboard Enter picked " + ((choiceCtx.SF.state.dialogue && choiceCtx.SF.state.dialogue.id) || "nothing") + " instead of the highlighted row");
  }
  if (choiceCtx.SF.state.dialogue.id !== "emberhold.maren.ask_hand") fail("keyboard pick did not branch to the hand line");
  if (Box.isOpen()) fail("ChoiceBox stayed open after the keyboard highlight pick");
  choiceCtx.SF.moveChoice = realMove;

  // F2: pad — move then A picks the highlighted row, not the stale choiceIndex.
  openMarenChoices();
  choiceCtx.SF.inputState = { padX: 0, padY: 0, padAEdge: false };
  choiceCtx.SF._padChoiceDir = 0;
  choiceCtx.SF.inputState.padY = 1;
  choiceCtx.SF.tickChoicePad();
  if (Box.index() !== 1) fail("pad highlight was " + Box.index());
  if (choiceCtx.SF.state.dialogue.choiceIndex !== 1) fail("pad did not keep dialogue.choiceIndex on the highlight");
  if (highlightedLabel() !== "What is this thing in my hand?") {
    fail("pad highlight was not on the second row: " + JSON.stringify(highlightedLabel()));
  }
  choiceCtx.SF.inputState.padY = 0;
  choiceCtx.SF.tickChoicePad();
  choiceCtx.SF.inputState.padAEdge = true;
  choiceCtx.SF.tickChoicePad();
  if (!choiceCtx.SF.state.dialogue || choiceCtx.SF.state.dialogue.id !== "emberhold.maren.ask_hand") {
    fail("pad A picked " + ((choiceCtx.SF.state.dialogue && choiceCtx.SF.state.dialogue.id) || "nothing") + " instead of the highlighted row");
  }
  if (choiceCtx.SF.state.dialogue.id !== "emberhold.maren.ask_hand") fail("pad pick did not branch to the hand line");
  if (Box.isOpen()) fail("ChoiceBox stayed open after the pad highlight pick");

  // F1: pause suspends the box; resume restores it and the highlight.
  openMarenChoices();
  sendKey("ArrowDown");
  if (Box.index() !== 1) fail("F1 setup highlight was " + Box.index());
  const sPause = choiceCtx.SF.state;
  sPause.pausedFrom = "dialogue";
  sPause.mode = "pause";
  Box.sync();
  if (Box.isOpen() || choiceCtx.document.getElementById("sf-choicebox")) fail("ChoiceBox stayed open after pause");
  if (!Box._held) fail("pause did not park the ChoiceBox session");
  sendKey("Enter");
  if (choiceCtx.SF.state.mode !== "pause") fail("paused key pick escaped pause");
  if (choiceCtx.SF.state.dialogue.phase !== "choice") fail("pause key listener settled the choice");
  sPause.mode = "dialogue";
  Box.sync();
  if (!Box.isOpen()) fail("ChoiceBox did not restore after resume");
  if (Box.index() !== 1) fail("resume lost the highlight, now " + Box.index());
  if (highlightedLabel() !== "What is this thing in my hand?") {
    fail("resume did not restore the highlighted row: " + JSON.stringify(highlightedLabel()));
  }

  // F1: load replaces the journey and must close the parked box.
  sPause.pausedFrom = "dialogue";
  sPause.mode = "pause";
  Box.sync();
  if (!Box._held) fail("pause did not park the box before load");
  choiceCtx.SF.state = { mode: "play", flags: {}, shardsHeld: 0 };
  Box.sync();
  if (Box.isOpen() || Box._held || choiceCtx.document.getElementById("sf-choicebox")) {
    fail("load left ChoiceBox or its listeners alive");
  }

  // F1: title from an open (and a parked) box.
  openMarenChoices();
  choiceCtx.SF.state.mode = "title";
  Box.sync();
  if (Box.isOpen() || Box._held || choiceCtx.document.getElementById("sf-choicebox")) {
    fail("title left ChoiceBox alive");
  }
  openMarenChoices();
  choiceCtx.SF.state.pausedFrom = "dialogue";
  choiceCtx.SF.state.mode = "pause";
  Box.sync();
  choiceCtx.SF.state.mode = "title";
  Box.sync();
  if (Box.isOpen() || Box._held || choiceCtx.document.getElementById("sf-choicebox")) {
    fail("title from pause left ChoiceBox parked");
  }

  // F1: end of dialogue / abort (a new node) closes the box.
  openMarenChoices();
  choiceCtx.SF.state.dialogue = null;
  choiceCtx.SF.state.mode = "play";
  Box.sync();
  if (Box.isOpen() || Box._held || choiceCtx.document.getElementById("sf-choicebox")) {
    fail("ending dialogue left ChoiceBox alive");
  }
  openMarenChoices();
  choiceCtx.SF.startDialogue("emberhold.wake");
  if (Box.isOpen() || Box._held || choiceCtx.document.getElementById("sf-choicebox")) {
    fail("starting a new dialogue left ChoiceBox alive");
  }

  await assertLiveChoiceFit(slotsEmpty);
  console.log("choicebox ok");
}

function loadChoicePlaywright() {
  const require = createRequire(fileURLToPath(import.meta.url));
  const candidates = ["playwright-core", "/tmp/pw/node_modules/playwright-core"];
  for (const name of candidates) {
    try { return require(name); } catch (err) { /* next */ }
  }
  fail("choice geometry needs playwright-core");
  return null;
}

function liveRectsHit(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

async function assertLiveChoiceFit(slotsEmpty) {
  const pw = loadChoicePlaywright();
  const chromium = (pw.default || pw).chromium;
  const chrome = process.env.CHROME || "/usr/bin/google-chrome";
  if (!fs.existsSync(chrome)) fail("choice geometry needs chrome at " + chrome);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".tmj": "application/json"
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/") rel = "/index.html";
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end("missing");
      return;
    }
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: chrome,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
  });
  try {
    for (const [width, height] of [[390, 844], [844, 390]]) {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: true
      });
      await context.addInitScript(() => {
        const stub = {
          controller: null,
          addEventListener() {},
          removeEventListener() {},
          register() { return Promise.resolve({}); },
          ready: Promise.resolve({ active: null })
        };
        try {
          Object.defineProperty(navigator, "serviceWorker", { configurable: true, get() { return stub; } });
        } catch (err) { /* ignore */ }
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(String(err)));
      await page.goto(origin + "/index.html", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.SF && SF.startDialogue && SF.fresh);
      const report = await page.evaluate(async () => {
        SF.uiModal = null;
        const s = SF.fresh();
        s.mode = "play";
        SF.state = s;
        SF.startDialogue("emberhold.maren.intro");
        let guard = 0;
        while (SF.state.mode === "dialogue" && SF.state.dialogue && SF.state.dialogue.phase !== "choice" && guard < 30) {
          SF.state.dialogue.lock = 0;
          SF.advanceDialogue();
          guard += 1;
        }
        if (SF.syncUI) SF.syncUI();
        window.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => {
          const start = performance.now();
          function tick() {
            const choice = document.getElementById("sf-choicebox");
            const style = choice && getComputedStyle(choice);
            const panelReady = !!(style && style.borderImageSource && style.borderImageSource.indexOf("choicebox-panel") >= 0);
            const cursor = document.querySelector("#sf-choicebox img.sf-choice-cursor");
            const cursorReady = !!(cursor && cursor.naturalWidth > 0);
            const slotsMissing = !!(document.querySelector(".sf-choicebox-note") && (document.querySelector(".sf-choicebox-note").textContent || "").indexOf("Empty:") === 0);
            if ((panelReady && cursorReady) || slotsMissing || performance.now() - start > 3000) resolve();
            else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });
        function boxOf(el) {
          if (!el || !el.getBoundingClientRect) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        }
        const choice = document.getElementById("sf-choicebox");
        const targets = [...document.querySelectorAll("#sf-choicebox button")].map(boxOf);
        const status = document.querySelector(".sf-choicebox-status");
        const rotate = document.getElementById("rotate");
        const choiceBox = boxOf(choice);
        let rotateOnTop = null;
        if (choiceBox && rotate) {
          const cx = Math.floor((choiceBox.left + choiceBox.right) / 2);
          const cy = Math.floor((choiceBox.top + choiceBox.bottom) / 2);
          const hit = document.elementFromPoint(cx, cy);
          rotateOnTop = !!(hit && (hit.id === "rotate" || (hit.closest && hit.closest("#rotate"))));
        }
        return {
          choice: choiceBox,
          line: boxOf(document.getElementById("line")),
          who: boxOf(document.getElementById("who")),
          targets,
          oldButtons: document.querySelectorAll("#dlg-choices button").length,
          images: [...document.querySelectorAll("#sf-choicebox img")].map((img) => img.naturalWidth),
          note: (document.querySelector(".sf-choicebox-note") || {}).textContent || "",
          statusHeight: status ? status.getBoundingClientRect().height : 0,
          statusHidden: !!(status && status.hidden),
          hasStatusClass: !!(choice && choice.classList.contains("has-status")),
          choiceZ: choice ? getComputedStyle(choice).zIndex : "",
          rotateZ: rotate ? getComputedStyle(rotate).zIndex : "",
          rotateDisplay: rotate ? getComputedStyle(rotate).display : "",
          rotateOnTop,
          lineText: (document.getElementById("line") || {}).textContent || "",
          handed: !!(SF.state.dialogue && SF.state.dialogue.choiceBox),
          vw: window.innerWidth,
          vh: window.innerHeight
        };
      });
      await context.close();
      if (errors.length) fail(width + "x" + height + " page error " + errors[0]);
      if (!report.handed) fail(width + "x" + height + " did not hand off to ChoiceBox");
      if (report.oldButtons !== 0) fail(width + "x" + height + " still painted " + report.oldButtons + " old choice buttons");
      if (!report.choice || !report.line) fail(width + "x" + height + " missing choice or line rect");
      if (report.lineText.indexOf("My knees") < 0) fail(width + "x" + height + " line was " + report.lineText);
      if (liveRectsHit(report.choice, report.line)) {
        fail(width + "x" + height + " ChoiceBox intersects the dialogue line");
      }
      if (report.who && report.who.height > 0 && liveRectsHit(report.choice, report.who)) {
        fail(width + "x" + height + " ChoiceBox intersects the speaker name");
      }
      report.targets.forEach((target, i) => {
        if (!target || target.width < 44 || target.height < 44) fail(width + "x" + height + " target " + i + " under 44px");
        if (target.left < -1 || target.top < -1 || target.right > report.vw + 1 || target.bottom > report.vh + 1) {
          fail(width + "x" + height + " target " + i + " leaves the viewport");
        }
        if (liveRectsHit(target, report.line)) fail(width + "x" + height + " target " + i + " intersects the dialogue line");
      });
      if (slotsEmpty) {
        if (report.images.length !== 0) fail(width + "x" + height + " rendered an empty slot image");
        if (report.note.indexOf("Empty:") !== 0) fail(width + "x" + height + " missing empty-slot notice");
        if (!(report.statusHeight >= 24) || !report.hasStatusClass) {
          fail(width + "x" + height + " empty-slot notice has no status band");
        }
      } else {
        if (report.images.some((widthPx) => !(widthPx > 0))) {
          fail(width + "x" + height + " rendered a broken slot image");
        }
        if (report.note) fail(width + "x" + height + " showed empty-slot notice " + JSON.stringify(report.note));
        if (report.statusHeight > 0.5 || report.hasStatusClass || !report.statusHidden) {
          fail(width + "x" + height + " reserved a status band while assets loaded");
        }
      }
      const choiceZ = parseFloat(report.choiceZ);
      const rotateZ = parseFloat(report.rotateZ);
      if (!(choiceZ < rotateZ)) {
        fail(width + "x" + height + " ChoiceBox z-index " + report.choiceZ + " is not below the rotate gate " + report.rotateZ);
      }
      if (width < height) {
        if (report.rotateDisplay !== "flex") fail(width + "x" + height + " rotate gate was " + report.rotateDisplay);
        if (!report.rotateOnTop) fail(width + "x" + height + " rotate gate was not on top of ChoiceBox");
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

function trackCtx() {
  const calls = [];
  return {
    calls,
    drawImage() {
      calls.push(["drawImage"].concat(Array.prototype.slice.call(arguments)));
    },
    fillRect() { calls.push(["fillRect"].concat(Array.prototype.slice.call(arguments))); },
    strokeRect() { calls.push(["strokeRect"]); },
    clearRect() { calls.push(["clearRect"]); },
    beginPath() { calls.push(["beginPath"]); },
    lineTo() { calls.push(["lineTo"]); },
    arc() { calls.push(["arc"]); },
    ellipse() { calls.push(["ellipse"]); },
    fill() { calls.push(["fill"]); },
    stroke() { calls.push(["stroke"]); },
    set globalAlpha(value) { calls.push(["globalAlpha", value]); },
    get globalAlpha() { return 1; },
    set filter(value) { calls.push(["filter", value]); },
    get filter() { return "none"; },
    set fillStyle(value) { calls.push(["fillStyle", value]); },
    set strokeStyle(value) { calls.push(["strokeStyle", value]); },
    set shadowBlur(value) { calls.push(["shadowBlur", value]); },
    set shadowColor(value) { calls.push(["shadowColor", value]); },
    set globalCompositeOperation(value) { calls.push(["globalCompositeOperation", value]); }
  };
}

function runOo02Checks() {
  const coreFiles = ["js/core/visual-object.js", "js/core/game.js", "js/core/scene-router.js"];
  const banned = /fillRect|strokeRect|clearRect|beginPath|lineTo|bezierCurveTo|quadraticCurveTo|createLinearGradient|createRadialGradient|createConicGradient|shadowBlur|shadowColor|globalCompositeOperation|globalAlpha|\bopacity\b|putImageData|createImageData|createPattern|ellipse\s*\(|\barc\s*\(|\.fill\s*\(|\.stroke\s*\(|\.filter\b|fillStyle|strokeStyle/;
  for (const file of coreFiles) {
    if (!fs.existsSync(file)) fail("missing " + file);
    const text = fs.readFileSync(file, "utf8");
    const hit = text.match(banned);
    if (hit) fail(file + " draws with code (" + hit[0] + ")");
  }
  const page = fs.readFileSync("index.html", "utf8");
  const worker = fs.readFileSync("sw.js", "utf8");
  const mainAt = page.indexOf('src="js/main.js"');
  const visualAt = page.indexOf('src="js/core/visual-object.js"');
  const gameAt = page.indexOf('src="js/core/game.js"');
  if (!(mainAt >= 0 && visualAt > mainAt && gameAt > visualAt)) fail("core scripts are out of order");
  if (page.indexOf("SF.boot();") < gameAt) fail("page does not boot after the Game root");
  for (const file of coreFiles) {
    if (!worker.includes('"' + file + '"')) fail("precache omits " + file);
  }
  {
    const cache = worker.match(/^\s*var CACHE\s*=\s*"([^"]+)"/m);
    if (!cache || cache[1] !== "shardfall-v" + gameVersion) fail("cache version moved");
  }
  const mainJs = fs.readFileSync("js/main.js", "utf8");
  if (!mainJs.includes("SF.VisualObject = function VisualObject")) fail("main.js does not assign SF.VisualObject");
  if (!mainJs.includes("SF.Game = function Game")) fail("main.js does not assign SF.Game");
  if (!mainJs.includes("SF.game = new SF.Game()")) fail("boot does not assign SF.game");
  if (!mainJs.includes("SF.game.attach(window)")) fail("boot does not attach the Game root");
  if (!mainJs.includes("game.startLoop()")) fail("boot does not start the Game loop");
  if (mainJs.includes("SF.defineGame") || mainJs.includes("SF.defineVisualObject")) {
    fail("define* shims are still in main.js");
  }
  if (!mainJs.includes('throw new Error("Game root is missing")')) fail("boot does not throw when the Game root is missing");
  const movedOffSf = [
    "SF.view =", "SF.map =", "SF.ctx =", "SF.portraitLock", "SF._resizeTick",
    "SF.resizeWrites", "SF.BASE_W", "SF.BASE_H", "SF.ASPECT_MIN", "SF.ASPECT_MAX",
    "SF.pixelScale"
  ];
  for (const token of movedOffSf) {
    if (mainJs.includes(token)) fail("boot still assigns " + token + " on SF");
  }
  const gameJs = fs.readFileSync("js/core/game.js", "utf8");
  const visualJs = fs.readFileSync("js/core/visual-object.js", "utf8");
  if (!gameJs.includes("Game.prototype.startLoop") || !gameJs.includes("Game.prototype.frame")) {
    fail("Game has no startLoop or frame");
  }
  if (gameJs.includes("SF.Game =") || visualJs.includes("SF.VisualObject =") || gameJs.includes("SF.game =") || gameJs.includes("SF.state =")) {
    fail("core files still assign constructors or bag members on SF");
  }
  if (gameJs.includes("defineGame") || visualJs.includes("defineVisualObject") || gameJs.includes("function bag") || gameJs.includes("host.game")) {
    fail("define* or host/bag shims are still in the core files");
  }
  const freeHelpers = ["function num(", "function imageSize(", "function rectOf(", "function resolveAsset(", "function anchorOffset("];
  for (const token of freeHelpers) {
    if (visualJs.includes(token)) fail("VisualObject still has a free helper: " + token);
  }
  if (!visualJs.includes("VisualObject.num =") || !visualJs.includes("VisualObject.resolveAsset =")) {
    fail("VisualObject helpers were not moved to statics");
  }
  if (typeof SF.VisualObject !== "function" || typeof SF.Game !== "function") {
    fail("VisualObject or Game did not load");
  }

  const problems = [];
  const errors = [];
  const prevConsole = context.console;
  const prevArt = context.Art;
  let artCalls = 0;
  const originalState = SF.state;
  const root = new SF.Game();
  if (root.BASE_W !== 640 || root.BASE_H !== 360 || root.ASPECT_MIN !== 4 / 3 || root.ASPECT_MAX !== 21 / 9) {
    problems.push("Game viewport constants were not stored");
  }
  if (root.view || root.map || root.ctx) problems.push("Game canvases were pre-attached");
  if (root.portraitLock !== false || root._resizeTick !== 0 || root.resizeWrites !== 0 || root.pixelScale !== 1) {
    problems.push("Game loop fields were not initialized");
  }
  if (typeof root.startLoop !== "function" || typeof root.frame !== "function") {
    problems.push("Game.startLoop or Game.frame is missing");
  }
  context.console = {
    log: prevConsole.log.bind(prevConsole),
    warn: prevConsole.warn.bind(prevConsole),
    error() { errors.push(Array.prototype.join.call(arguments, " ")); }
  };
  context.Art = {
    sprite() { artCalls += 1; }
  };
  SF.VisualObject.missingAsset = null;
  try {
    const image = { width: 10, height: 6, complete: true, naturalWidth: 10, naturalHeight: 6, id: "sprite" };
    const visual = new SF.VisualObject({
      image,
      x: 20,
      y: 30,
      anchor: "center",
      z: 5,
      name: "probe",
      opacity: 0,
      alpha: 0
    });
    if (visual.parent) problems.push("VisualObject attached itself");
    if (visual.z !== 5 || visual.x !== 20 || visual.y !== 30) problems.push("position or z was not stored");
    const ctx = trackCtx();
    visual.update(0.016);
    if (ctx.calls.length) problems.push("update drew");
    if (visual.draw(ctx) !== false) problems.push("draw ran before attach");
    if (ctx.calls.length) problems.push("detached draw painted");

    const bare = {};
    visual.attach(bare);
    if (visual.parent !== bare) problems.push("attach did not keep the parent");
    visual.attach(bare);
    if (visual.draw(ctx) !== true) problems.push("attached draw returned false");
    const painted = ctx.calls[0];
    if (!painted || painted[0] !== "drawImage" || painted[1] !== image) problems.push("draw did not blit the image");
    if (painted && (painted[2] !== 0 || painted[3] !== 0 || painted[4] !== 10 || painted[5] !== 6)) {
      problems.push("full image source rect was " + JSON.stringify(painted && painted.slice(2, 6)));
    }
    if (painted && (painted[6] !== 15 || painted[7] !== 27 || painted[8] !== 10 || painted[9] !== 6)) {
      problems.push("center anchor dest was " + JSON.stringify(painted && painted.slice(6)));
    }
    if (ctx.calls.length !== 1) problems.push("draw used more than the image blit");
    if (errors.length) problems.push("a loaded image logged " + errors.join(" | "));

    visual.detach();
    if (visual.parent) problems.push("detach left the parent");
    const after = trackCtx();
    if (visual.draw(after) !== false || after.calls.length) problems.push("detach did not stop drawing");

    root.attach(null);
    if (root.parent || SF.game === root) problems.push("Game attached to nothing");
    const alias = context.window.SF;
    root.attach(context.window);
    root.attach({ id: "other-host" });
    if (context.window.SF !== alias) problems.push("Game replaced window.SF");
    if (root.parent !== context.window) problems.push("Game attach was not single");
    if (alias.game === root) problems.push("attach published SF.game");
    SF.game = root;
    if (alias.game !== root) problems.push("SF.game was not the Game root");
    if (root.sf !== alias) problems.push("game.sf is not the SF alias");
    if (root.state !== originalState) problems.push("game.state is not SF.state");
    originalState.oo02probe = 1;
    if (root.state.oo02probe !== 1) problems.push("game.state is a copy");
    delete originalState.oo02probe;

    const marker = { mode: "play", oo02: 7 };
    SF.state = marker;
    const seen = root.state;
    const written = { mode: "title", oo02: 8 };
    root.state = written;
    const wrote = SF.state;
    SF.state = originalState;
    if (seen !== marker) problems.push("game.state did not follow an SF.state replacement");
    if (wrote !== written) problems.push("game.state did not write through to SF.state");

    const low = new SF.VisualObject({ image, x: 1, y: 2, anchor: { x: 0, y: 0 }, z: 0, name: "low" });
    const high = new SF.VisualObject({ image, x: 3, y: 4, z: 2, name: "high" });
    const tied = new SF.VisualObject({
      image,
      frame: { x: 2, y: 4, w: 8, h: 4 },
      x: 9,
      y: 11,
      anchor: "topleft",
      z: 2,
      name: "tied"
    });
    const seenUpdate = [];
    low.update = function (dt) { seenUpdate.push("low:" + dt); };
    high.update = function (dt) { seenUpdate.push("high:" + dt); };
    tied.update = function (dt) { seenUpdate.push("tied:" + dt); };
    high.attach(root);
    low.attach(root);
    tied.attach(root);
    high.attach(root);
    if (root.objects().length !== 3) problems.push("register duplicated or dropped an object");
    const insertion = root.objects().map((obj) => obj.name);
    if (insertion.join(",") !== "high,low,tied") problems.push("registration order was " + insertion.join(","));
    const popped = root.objects();
    popped.pop();
    if (root.objects().length !== 3) problems.push("objects() returned the live list");
    root.update(0.5);
    if (seenUpdate.join(",") !== "low:0.5,high:0.5,tied:0.5") {
      problems.push("update order was " + seenUpdate.join(","));
    }
    const orderedCtx = trackCtx();
    root.draw(orderedCtx);
    const drawn = orderedCtx.calls.filter((call) => call[0] === "drawImage");
    if (drawn.length !== 3) problems.push("Game.draw blits " + drawn.length);
    if (orderedCtx.calls.length !== drawn.length) problems.push("Game.draw used a code-art call");
    if (drawn[0][1] !== image || drawn[0][6] !== 1 || drawn[0][7] !== 2) {
      problems.push("low z blit was " + JSON.stringify(drawn[0] && drawn[0].slice(6)));
    }
    if (drawn[2][2] !== 2 || drawn[2][3] !== 4 || drawn[2][4] !== 8 || drawn[2][5] !== 4 || drawn[2][6] !== 9 || drawn[2][7] !== 11) {
      problems.push("atlas frame blit was " + JSON.stringify(drawn[2] && drawn[2].slice(2)));
    }
    tied.detach();
    if (root.objects().some((obj) => obj === tied)) problems.push("detach left the object registered");
    if (root.ordered().map((obj) => obj.name).join(",") !== "low,high") problems.push("ordered list kept a detached object");

    const missingCtx = trackCtx();
    const missing = new SF.VisualObject({ image: null, x: 4, y: 5, name: "gone" });
    missing.attach(root);
    const unloaded = new SF.VisualObject({
      image: { complete: false, naturalWidth: 0, width: 16, height: 16 },
      x: 0,
      y: 0
    });
    unloaded.attach(root);
    const broken = new SF.VisualObject({
      image: { complete: true, naturalWidth: 0, naturalHeight: 0, width: 16, height: 16 },
      x: 0,
      y: 0
    });
    broken.attach(root);
    if (missing.draw(missingCtx) !== false || unloaded.draw(missingCtx) !== false || broken.draw(missingCtx) !== false) {
      problems.push("a missing image drew");
    }
    if (missingCtx.calls.length) problems.push("a missing image used the canvas: " + missingCtx.calls[0][0]);
    if (artCalls) problems.push("a missing image used code art");
    if (!errors.some((line) => line.indexOf("missing asset") >= 0)) problems.push("missing image did not log");
    const beforePlaceholder = errors.length;
    const placeholder = { width: 3, height: 3, complete: true, naturalWidth: 3, naturalHeight: 3, id: "placeholder" };
    SF.VisualObject.missingAsset = placeholder;
    const standCtx = trackCtx();
    if (missing.draw(standCtx) !== true) problems.push("missing-asset hook did not draw its image");
    if (standCtx.calls.length !== 1 || standCtx.calls[0][0] !== "drawImage" || standCtx.calls[0][1] !== placeholder) {
      problems.push("missing-asset hook did not blit only the placeholder");
    }
    if (standCtx.calls[0] && (standCtx.calls[0][6] !== 2.5 || standCtx.calls[0][7] !== 3.5)) {
      problems.push("placeholder anchor dest was " + JSON.stringify(standCtx.calls[0] && standCtx.calls[0].slice(6)));
    }
    if (errors.length <= beforePlaceholder) problems.push("placeholder path skipped the console error");
    if (artCalls) problems.push("placeholder path used code art");
    SF.VisualObject.missingAsset = null;
    missing.detach();
    unloaded.detach();
    broken.detach();
  } finally {
    SF.state = originalState;
    SF.VisualObject.missingAsset = null;
    context.console = prevConsole;
    context.Art = prevArt;
    if (SF.game === root) SF.game = harnessGame;
  }
  if (problems.length) fail(problems[0]);
  console.log("oo02 ok");
}

// OO-03: SceneRouter owns which scene is active and which screen paints.
function runOo03Checks() {
  const routerFile = "js/core/scene-router.js";
  if (!fs.existsSync(routerFile)) fail("missing " + routerFile);
  const routerJs = fs.readFileSync(routerFile, "utf8");
  if (/\bSF\.[A-Za-z_$][\w$]*\s*(=[^=]|\+=|-=)/.test(routerJs)) fail("scene-router.js assigns on SF");
  if (!routerJs.includes("SceneRouter.prototype.go =") || !routerJs.includes("SceneRouter.prototype.draw =")) {
    fail("SceneRouter has no go or draw");
  }
  if (!routerJs.includes("SceneRouter.prototype.notePaint =")) fail("SceneRouter does not own the overlay paint stamp");
  if (/^\s*function\s+\w+\s*\(/m.test(routerJs)) {
    fail("scene-router.js has a free helper function");
  }
  const mainJs = fs.readFileSync("js/main.js", "utf8");
  if (!mainJs.includes("SF.SceneRouter = function SceneRouter")) fail("main.js does not assign SF.SceneRouter");
  if (mainJs.includes("noteOverlayPaint") || mainJs.includes("_paintedOverlay") || mainJs.includes("_overlayPaintAt")) {
    fail("overlay paint stamp is still on SF");
  }
  const gameJs = fs.readFileSync("js/core/game.js", "utf8");
  if (!gameJs.includes("this.scenes = new Router()")) fail("Game does not own the SceneRouter");
  if (gameJs.includes("SF.draw(")) fail("Game frame still calls SF.draw");
  if (!gameJs.includes("this.scenes.draw()") || !gameJs.includes("this.scenes.notePaint()")) {
    fail("Game frame does not draw through the SceneRouter");
  }
  const fieldJs = fs.readFileSync("js/draw.js", "utf8");
  const battleJs = fs.readFileSync("js/battle/draw.js", "utf8");
  if (/\bSF\.draw\s*=/.test(fieldJs) || /\bSF\.draw\s*=/.test(battleJs)) fail("SF.draw patch chain is back");
  if (battleJs.includes("baseDraw") || battleJs.includes("BattleUI")) fail("battle draw still wraps the field draw");
  if (fieldJs.includes("drawTitleScene")) fail("field draw still picks the title screen");
  const page = fs.readFileSync("index.html", "utf8");
  const gameAt = page.indexOf('src="js/core/game.js"');
  const routerAt = page.indexOf('src="js/core/scene-router.js"');
  if (!(routerAt > gameAt && gameAt >= 0)) fail("scene-router.js loads before game.js");
  if (page.indexOf("SF.boot();") < routerAt) fail("page boots before the SceneRouter loads");
  if (!fs.readFileSync("sw.js", "utf8").includes('"js/core/scene-router.js"')) fail("precache omits js/core/scene-router.js");

  // Every mode change in js/ goes through SceneRouter.go.
  const writes = [];
  for (const full of walkJs("js")) {
    if (full === routerFile) continue;
    const lines = fs.readFileSync(full, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/\.mode\s*=[^=]/.test(line) && !/dataset\.mode\s*=/.test(line)) writes.push(full + ":" + (i + 1));
    });
  }
  if (writes.length) fail("mode written outside SceneRouter: " + writes.join(", "));

  const problems = [];
  const router = SF.game && SF.game.scenes;
  if (!(router instanceof SF.SceneRouter)) problems.push("harness Game has no SceneRouter");
  if (router && router.game !== SF.game) problems.push("SceneRouter is not attached to its Game");
  const loose = new SF.SceneRouter();
  let threw = false;
  try { loose.current(); } catch (err) { threw = true; }
  if (!threw) problems.push("an unattached SceneRouter did not throw");
  loose.attach({ state: { mode: "title" } });
  loose.attach({ state: { mode: "other" } });
  if (loose.current() !== "title") problems.push("SceneRouter attach was not single");
  threw = false;
  try { loose.go(""); } catch (err) { threw = true; }
  if (!threw) problems.push("go with no scene name did not throw");
  threw = false;
  try { new SF.SceneRouter().attach({ state: null }).go("play"); } catch (err) { threw = true; }
  if (!threw) problems.push("go with no state did not throw");
  const orphan = new SF.Game();
  if (!(orphan.scenes instanceof SF.SceneRouter) || orphan.scenes.game !== orphan) problems.push("new Game did not build its router");

  const original = SF.state;
  const prevField = SF.drawField;
  const prevBattle = SF.drawBattle;
  const prevTitle = SF.drawTitleScene;
  const prevBlobs = SF.blobs;
  const prevView = SF.game.view;
  const prevCtx = SF.game.ctx;
  const prevW = SF.viewW;
  const prevH = SF.viewH;
  const prevDpr = SF.dpr;
  const painted = [];
  try {
    SF.drawField = () => painted.push("field");
    SF.drawBattle = () => painted.push("battle");
    SF.drawTitleScene = () => painted.push("title");
    SF.blobs = SF.blobs || {};
    SF.game.view = {};
    SF.game.ctx = {};
    SF.viewW = 640;
    SF.viewH = 360;
    SF.dpr = 1;
    const s = SF.fresh();
    SF.state = s;
    router.history.length = 0;
    const start = 0;
    router.go("title");
    router.draw();
    router.go("play");
    router.draw();
    s.voyage = null;
    router.go("voyage");
    router.draw();
    router.go("play");
    s.battle = { actors: [], phase: "menu" };
    router.go("battle");
    router.draw();
    router.go("results");
    router.draw();
    s.battle = null;
    router.go("play");
    router.draw();
    if (painted.join(",") !== "title,field,field,battle,battle,field") problems.push("router screens were " + painted.join(","));
    const steps = router.history.slice(start).map((h) => h.to).join(",");
    if (steps !== "title,play,voyage,play,battle,results,play") problems.push("router history was " + steps);
    if (s.mode !== "play") problems.push("router did not write the live state");
    const next = SF.fresh();
    router.go("play", next);
    if (next.mode !== "play" || SF.state !== s) problems.push("go(name, state) did not write the given state");
    for (let i = 0; i < SF.SceneRouter.HISTORY + 4; i++) router.go("play");
    if (router.history.length !== SF.SceneRouter.HISTORY) problems.push("router history is not bounded");
    SF.drawField = undefined;
    threw = false;
    try { router.draw(); } catch (err) { threw = true; }
    if (!threw) problems.push("a missing field drawer did not throw");
  } finally {
    SF.state = original;
    SF.drawField = prevField;
    SF.drawBattle = prevBattle;
    SF.drawTitleScene = prevTitle;
    SF.blobs = prevBlobs;
    SF.game.view = prevView;
    SF.game.ctx = prevCtx;
    SF.viewW = prevW;
    SF.viewH = prevH;
    SF.dpr = prevDpr;
  }
  if (problems.length) fail(problems[0]);
  console.log("oo03 ok");
}

function walkJs(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = dir + "/" + name;
    if (fs.statSync(full).isDirectory()) out.push(...walkJs(full));
    else if (name.endsWith(".js")) out.push(full);
  }
  return out;
}

await runChoiceBoxChecks();

runOo02Checks();

runOo03Checks();

runOo04Checks();
runOo08Checks();
await runGuidanceArtChecks();

if (process.env.SF_SKIP_PAIR_PROOF !== "1") {
  provePrecacheRejectsExtraV1(readBackdropCatalog, fail, ".");
  console.log("precache exact-match ok, caught re-added wreck v1 path");
  const pairDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo05-smoke-pair-"));
  const pair = makeFlippedPairSite(pairDir);
  // When no catalog id is unready, there is nothing to flip. The ninth-entry
  // fresh-boot in tools/battle-backdrop-check.mjs (spawned earlier) is the
  // proof that a new area is still data plus art only.
  if (pair) {
    assertBackdropCatalogOnSite(pair.dest);
    const flipped = readBackdropCatalog(pair.dest);
    if (flipped.readyIds.indexOf(pair.flipId) < 0) fail("future-pair catalog did not adopt " + pair.flipId);
    if (flipped.unreadyIds.indexOf(pair.flipId) >= 0) fail("future-pair still lists " + pair.flipId + " as unready");
    if (flipped.readyIds.length !== pair.info.readyIds.length + 1) {
      fail("future-pair ready count was " + flipped.readyIds.length);
    }
    console.log("future-pair catalog ok, " + pair.flipId + " ready from data + art only");
    try { fs.rmSync(pairDir, { recursive: true, force: true }); } catch (err) {}
  }
}

console.log("smoke ok");

// OO-04: BattleBackdrop owns one four-layer real-art backdrop per battle area.
function runOo04Checks() {
  const file = "js/battle/battle-backdrop.js";
  if (!fs.existsSync(file)) fail("missing " + file);
  const src = fs.readFileSync(file, "utf8");
  if (/\bSF\.[A-Za-z_$][\w$]*\s*(=[^=]|\+=|-=)/.test(src)) fail("battle-backdrop.js assigns on SF");
  if (/\bSF\./.test(src)) fail("battle-backdrop.js has an SF.* site");
  if (/^\s*function\s+\w+\s*\(/m.test(src)) fail("battle-backdrop.js has a free helper function");
  const banned = /fillRect|strokeRect|clearRect|beginPath|lineTo|bezierCurveTo|quadraticCurveTo|createLinearGradient|createRadialGradient|createConicGradient|shadowBlur|shadowColor|globalCompositeOperation|globalAlpha|\bopacity\b|putImageData|createImageData|createPattern|ellipse\s*\(|\barc\s*\(|\.fill\s*\(|\.stroke\s*\(|\.filter\b|fillStyle|strokeStyle|\.clip\s*\(/;
  const hit = src.match(banned);
  if (hit) fail(file + " draws with code (" + hit[0] + ")");
  const mainJs = fs.readFileSync("js/main.js", "utf8");
  if (!mainJs.includes("SF.BattleBackdrop = function BattleBackdrop")) fail("main.js does not assign SF.BattleBackdrop");
  if (!mainJs.includes("SF.BattleBackdropData =")) fail("main.js does not assign SF.BattleBackdropData");
  const gameJs = fs.readFileSync("js/core/game.js", "utf8");
  if (!gameJs.includes("this.battleBackdrop = new Backdrop()")) fail("Game does not own the BattleBackdrop instance");
  if (gameJs.includes("battleBackdrop.attach") || gameJs.includes("this.battleBackdrop.attach")) {
    fail("Game attaches the BattleBackdrop; the battle screen must own the attach point");
  }
  const drawJs = fs.readFileSync("js/battle/draw.js", "utf8");
  if (!drawJs.includes("backdrop.attach(game)") || !drawJs.includes("backdrop.draw(")) {
    fail("battle screen is not the BattleBackdrop attach and draw point");
  }
  if (drawJs.includes("BattleGfx.paintBg")) fail("battle draw still paints the backdrop itself");
  const attachSites = [];
  for (const full of walkJs("js")) {
    fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => {
      if (/\bbattleBackdrop\.attach\s*\(|\bbackdrop\.attach\s*\(/.test(line)) {
        attachSites.push(full + ":" + (i + 1));
      }
    });
  }
  if (attachSites.length !== 1 || attachSites[0].indexOf("js/battle/draw.js:") !== 0) {
    fail("BattleBackdrop attach sites were " + attachSites.join(", "));
  }
  const dataFile = "js/data/battle-backdrops.js";
  if (!fs.existsSync(dataFile)) fail("missing " + dataFile);
  const catalogInfo = readBackdropCatalog(".");
  const readyIds = catalogInfo.readyIds;
  const unreadyIds = catalogInfo.unreadyIds;
  catalogInfo.catalog.ids.forEach((id) => {
    if (src.indexOf(id) >= 0) fail("battle-backdrop.js still hard-codes area ids");
  });
  const page = fs.readFileSync("index.html", "utf8");
  const routerAt = page.indexOf('src="js/core/scene-router.js"');
  const backdropAt = page.indexOf('src="js/battle/battle-backdrop.js"');
  const catalogAt = page.indexOf('src="js/data/battle-backdrops.js"');
  if (!(backdropAt > routerAt && routerAt >= 0)) fail("battle-backdrop.js loads before scene-router.js");
  if (catalogAt < 0) fail("page omits js/data/battle-backdrops.js");
  if (page.indexOf("SF.boot();") < backdropAt || page.indexOf("SF.boot();") < catalogAt) {
    fail("page boots before BattleBackdrop or its catalog loads");
  }
  const worker = fs.readFileSync("sw.js", "utf8");
  if (!worker.includes('"js/battle/battle-backdrop.js"')) {
    fail("precache omits js/battle/battle-backdrop.js");
  }
  if (!worker.includes('"js/data/battle-backdrops.js"')) fail("precache omits js/data/battle-backdrops.js");
  if (!worker.includes('importScripts("js/data/battle-backdrops.js")')) {
    fail("sw.js does not read backdrop art from the catalog");
  }
  const layersList = ((catalogInfo.catalog.layers) || []).map((spec) => spec.id);
  if (layersList.join(",") !== "sky,far,mid,floor") fail("catalog layers were " + layersList.join(","));
  readyIds.forEach((id) => {
    layersList.forEach((layer) => {
      const rel = catalogInfo.areaLayerPath(id, layer);
      if (!fs.existsSync(rel)) fail("missing " + rel);
      if (worker.includes('"' + rel + '"')) fail("sw.js hard-codes " + rel);
    });
  });
  const catalog = catalogInfo.catalog;
  if (!catalog || catalog.defaultId !== catalogInfo.defaultId) fail("catalog defaultId was " + (catalog && catalog.defaultId));
  const precache = catalogInfo.precache;
  const mismatch = catalogInfo.precacheMismatches();
  if (mismatch.extra.length || mismatch.missing.length || (precache || []).length !== mismatch.expected.length) {
    fail("catalog precache was not exactly the ready rows' active paths (extra " +
      mismatch.extra.join(", ") + "; missing " + mismatch.missing.join(", ") + ")");
  }

  const problems = [];
  const backdrop = SF.game && SF.game.battleBackdrop;
  if (!(backdrop instanceof SF.BattleBackdrop)) problems.push("harness Game has no BattleBackdrop");
  if (backdrop && backdrop._attached) problems.push("harness BattleBackdrop was attached at construction");
  const loose = new SF.BattleBackdrop();
  let threw = false;
  try { loose.draw({ drawImage() {} }, catalogInfo.defaultId, 844, 390, 0); } catch (err) { threw = true; }
  if (!threw) problems.push("an unattached BattleBackdrop did not throw");
  loose.attach({ register() {} });
  loose.attach({ register() { problems.push("second attach was not ignored"); } });
  if (!loose._attached) problems.push("BattleBackdrop did not attach");

  const ids = SF.BattleBackdrop.IDS;
  const layers = SF.BattleBackdrop.LAYERS;
  if (!ids || !ids.length) problems.push("manifest lists no areas");
  readyIds.concat(unreadyIds).forEach((id) => {
    if (ids.indexOf(id) < 0) problems.push("catalog missing " + id);
  });
  if (!layers || layers.join(",") !== "sky,far,mid,floor") problems.push("layers were " + (layers && layers.join(",")));
  if (SF.BattleBackdrop.SIZE.w !== 480 || SF.BattleBackdrop.SIZE.h !== 270) problems.push("plate size was not 480x270");
  if (SF.BattleBackdrop.HORIZON !== 124) problems.push("plate horizon was not 124");
  ids.forEach((id) => {
    const row = SF.BattleBackdrop.entry(id);
    const shouldReady = readyIds.indexOf(id) >= 0;
    if (!row || !!row.ready !== shouldReady) problems.push(id + " ready was " + !!(row && row.ready));
    const ver = (row && row.version) || (catalog && catalog.version) || "v1";
    if (!row || row.kit !== "shardfall/battle/backdrops/" + id + "/" + ver + "/") problems.push(id + " kit path was wrong");
    layers.forEach((layer) => {
      const path = loose.pathFor(id, layer);
      if (path !== "assets/battle/backdrops/" + id + "/" + ver + "/" + layer + ".png") problems.push(id + " " + layer + " path was " + path);
    });
  });
  if (SF.BattleBackdrop.DEFAULT_ID !== catalogInfo.defaultId) problems.push("DEFAULT_ID was " + SF.BattleBackdrop.DEFAULT_ID);
  if (SF.BattleBackdrop.resolveId("missing") !== SF.BattleBackdrop.DEFAULT_ID) problems.push("unknown id did not fall back to the catalog default");

  function checkFit(w, h, label) {
    const fit = SF.BattleBackdrop.fit(w, h);
    const horizon = SF.BattleBackdrop.canvasHorizon(w, h);
    if (fit.horizon !== horizon) problems.push(label + " horizon was " + fit.horizon);
    if (fit.scale !== Math.floor(fit.scale) || fit.scale < 1) problems.push(label + " scale was not a positive integer");
    if (fit.w / fit.scale !== 480 || fit.h / fit.scale !== 270) problems.push(label + " dest was stretched");
    if (fit.y + 124 * fit.scale !== horizon) problems.push(label + " plate Y 124 missed the canvas horizon");
    if (fit.x > 0 || fit.y > 0 || fit.x + fit.w < w || fit.y + fit.h < h) problems.push(label + " did not cover");
    return fit;
  }
  const phone = checkFit(844, 390, "844x390");
  if (phone.scale !== 2) problems.push("844x390 scale was " + phone.scale);
  checkFit(640, 360, "640x360");
  checkFit(390, 844, "390x844");
  checkFit(375, 667, "375x667");

  const calls = [];
  loose.fallback = function (ctx, id, w, h, t) { calls.push([id, w, h, t]); };
  const unreadyProbe = unreadyIds[0];
  if (unreadyProbe) {
    if (loose.draw({ drawImage() { problems.push("unready drawImage"); } }, unreadyProbe, 844, 390, 3) !== false) {
      problems.push("unready draw reported real art");
    }
    if (calls.length !== 1 || calls[0][0] !== unreadyProbe) problems.push("unready draw did not use today's path");
  }

  const manifest = SF.BattleBackdrop.MANIFEST;
  manifest.test_missing = { ready: true };
  threw = false;
  let msg = "";
  try { loose.imagesFor("test_missing"); } catch (err) { threw = true; msg = String(err && err.message || err); }
  delete manifest.test_missing;
  if (!threw || msg.indexOf("missing manifest entry") < 0) problems.push("missing manifest entry did not throw: " + msg);

  const probeReady = catalogInfo.defaultId;
  const row = manifest[probeReady];
  const wasReady = row.ready;
  row.ready = true;
  threw = false;
  msg = "";
  try { loose.imagesFor(probeReady); } catch (err) { threw = true; msg = String(err && err.message || err); }
  if (!threw || msg.indexOf("missing art") < 0) problems.push("ready area with no images did not throw: " + msg);

  const images = {};
  layers.forEach((layer) => {
    images[layer] = { width: 480, height: 270, complete: true, naturalWidth: 480, naturalHeight: 270, id: layer };
  });
  loose.setLayers(probeReady, images);
  const blits = [];
  const ctx = {
    drawImage() { blits.push(Array.prototype.slice.call(arguments)); },
    set imageSmoothingEnabled(value) { this._smooth = value; }
  };
  loose.fallback = function () { problems.push("ready draw used today's path"); };
  const drew = loose.draw(ctx, probeReady, 844, 390, 0);
  row.ready = wasReady;
  delete loose.images[probeReady];
  if (drew !== true) problems.push("ready draw did not blit the layers");
  if (blits.length !== 4) problems.push("ready draw blit count was " + blits.length);
  const fit = SF.BattleBackdrop.fit(844, 390);
  layers.forEach((layer, i) => {
    const blit = blits[i];
    if (!blit || blit[0] !== images[layer] || blit[1] !== fit.x || blit[2] !== fit.y || blit[3] !== fit.w || blit[4] !== fit.h) {
      problems.push("layer " + layer + " blit was " + JSON.stringify(blit));
    }
  });

  const orphan = new SF.Game();
  if (!(orphan.battleBackdrop instanceof SF.BattleBackdrop) || orphan.battleBackdrop._attached) {
    problems.push("new Game did not build an unattached BattleBackdrop");
  }

  if (problems.length) fail(problems[0]);
  console.log("oo04 ok");
}

// OO-08: BattleFoeSprite owns one catalog-driven sheet per ready Act 1 foe.
function runOo08Checks() {
  const file = "js/battle/battle-foe-sprite.js";
  if (!fs.existsSync(file)) fail("missing " + file);
  const src = fs.readFileSync(file, "utf8");
  if (/\bSF\.[A-Za-z_$][\w$]*\s*(=[^=]|\+=|-=)/.test(src)) fail("battle-foe-sprite.js assigns on SF");
  if (/\bSF\./.test(src)) fail("battle-foe-sprite.js has an SF.* site");
  if (/^\s*function\s+\w+\s*\(/m.test(src)) fail("battle-foe-sprite.js has a free helper function");
  const banned = /fillRect|strokeRect|clearRect|beginPath|lineTo|bezierCurveTo|quadraticCurveTo|createLinearGradient|createRadialGradient|createConicGradient|shadowBlur|shadowColor|globalCompositeOperation|globalAlpha|\bopacity\b|putImageData|createImageData|createPattern|ellipse\s*\(|\barc\s*\(|\.fill\s*\(|\.stroke\s*\(|\.filter\b|fillStyle|strokeStyle|\.clip\s*\(/;
  const hit = src.match(banned);
  if (hit) fail(file + " draws with code (" + hit[0] + ")");
  const mainJs = fs.readFileSync("js/main.js", "utf8");
  if (!mainJs.includes("SF.BattleFoeSprite = function BattleFoeSprite")) fail("main.js does not assign SF.BattleFoeSprite");
  if (!mainJs.includes("SF.BattleFoeData =")) fail("main.js does not assign SF.BattleFoeData");
  const gameJs = fs.readFileSync("js/core/game.js", "utf8");
  if (!gameJs.includes("this.battleFoeSprite = new FoeSprite()")) fail("Game does not own the BattleFoeSprite instance");
  if (gameJs.includes("battleFoeSprite.attach") || gameJs.includes("this.battleFoeSprite.attach")) {
    fail("Game attaches the BattleFoeSprite; the battle screen must own the attach point");
  }
  const drawJs = fs.readFileSync("js/battle/draw.js", "utf8");
  if (!drawJs.includes("foeSprite.attach(game)")) fail("battle screen is not the BattleFoeSprite attach point");
  const attachSites = [];
  for (const full of walkJs("js")) {
    fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => {
      if (/\bbattleFoeSprite\.attach\s*\(|\bfoeSprite\.attach\s*\(/.test(line)) {
        attachSites.push(full + ":" + (i + 1));
      }
    });
  }
  if (attachSites.length !== 1 || attachSites[0].indexOf("js/battle/draw.js:") !== 0) {
    fail("BattleFoeSprite attach sites were " + attachSites.join(", "));
  }
  const dataFile = "js/data/battle-foes.js";
  if (!fs.existsSync(dataFile)) fail("missing " + dataFile);
  const dataSrc = fs.readFileSync(dataFile, "utf8");
  const page = fs.readFileSync("index.html", "utf8");
  const routerAt = page.indexOf('src="js/core/scene-router.js"');
  const foeAt = page.indexOf('src="js/battle/battle-foe-sprite.js"');
  const catalogAt = page.indexOf('src="js/data/battle-foes.js"');
  if (!(foeAt > routerAt && routerAt >= 0)) fail("battle-foe-sprite.js loads before scene-router.js");
  if (catalogAt < 0) fail("page omits js/data/battle-foes.js");
  if (page.indexOf("SF.boot();") < foeAt || page.indexOf("SF.boot();") < catalogAt) {
    fail("page boots before BattleFoeSprite or its catalog loads");
  }
  const worker = fs.readFileSync("sw.js", "utf8");
  if (!worker.includes('"js/battle/battle-foe-sprite.js"')) fail("precache omits js/battle/battle-foe-sprite.js");
  if (!worker.includes('"js/data/battle-foes.js"')) fail("precache omits js/data/battle-foes.js");
  if (!worker.includes('importScripts("js/data/battle-foes.js")')) {
    fail("sw.js does not read foe art from the catalog");
  }
  const box = { window: null, self: null };
  box.window = box;
  box.self = box;
  vm.runInContext(dataSrc, vm.createContext(box), { filename: dataFile });
  const catalog = box.SF && box.SF.BattleFoeData;
  if (!catalog || !Array.isArray(catalog.ids) || !catalog.ids.length) fail("foe catalog lists no foes");
  const readyIds = [];
  catalog.ids.forEach((id) => {
    if (src.indexOf(id) >= 0) fail("battle-foe-sprite.js still hard-codes foe ids");
    const row = catalog.foes && catalog.foes[id];
    if (row && row.ready) readyIds.push(id);
  });
  readyIds.forEach((id) => {
    const rel = catalog.foes[id].path;
    if (!fs.existsSync(rel)) fail("missing " + rel);
    if (worker.includes('"' + rel + '"')) fail("sw.js hard-codes " + rel);
  });
  const expected = readyIds.map((id) => catalog.foes[id].path);
  const precache = catalog.precache || [];
  const extra = precache.filter((p) => expected.indexOf(p) < 0);
  const missing = expected.filter((p) => precache.indexOf(p) < 0);
  if (extra.length || missing.length || precache.length !== expected.length) {
    fail("foe catalog precache was not exactly the ready rows' paths (extra " +
      extra.join(", ") + "; missing " + missing.join(", ") + ")");
  }
  if (!catalog.kinds || catalog.kinds.ashmite !== "ashling" || catalog.kinds.maw !== "cinder_maw") {
    fail("foe catalog is missing the kind-to-id map");
  }
  const sprite = SF.game && SF.game.battleFoeSprite;
  const problems = [];
  if (!(sprite instanceof SF.BattleFoeSprite)) problems.push("harness Game has no BattleFoeSprite");
  if (sprite && sprite._attached) problems.push("harness BattleFoeSprite was attached at construction");
  const orphan = new SF.Game();
  if (!(orphan.battleFoeSprite instanceof SF.BattleFoeSprite) || orphan.battleFoeSprite._attached) {
    problems.push("new Game did not build an unattached BattleFoeSprite");
  }
  if (problems.length) fail(problems[0]);
  console.log("oo08 ok");
}

// The real lamp lighting, through SF.entityList and the real Place shards
// path (SF.tryInteract -> SF.tryLamp -> SF.beginCutscene -> SF.update): the
// lamp is unlit.png until the lighting applies, then lit_loop.png. `G` is the
// smoke context in the tile world on Emberhold with `state` as its state.
function runGuidanceLampChecks(G, state) {
  const dir = "js/field/guidance/";
  const load = (file) => vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  if (!G.FieldFeelData.guidance) load("js/data/field-guidance.js");
  if (!G.Game.GuidanceSheet) ["guidance-sheet.js", "guidance-landmark.js", "lamp-ready-glow.js", "lamp-reveal-bloom.js", "breadcrumb-trail.js", "dash-edge.js", "interact-glint.js"].forEach((f) => load(dir + f));
  if (!G.entityList) load("js/draw/entities.js");
  const cat = G.FieldFeelData.guidance;
  const keptGame = {};
  const names = { guidanceLandmark: "GuidanceLandmark", lampReadyGlow: "LampReadyGlow", lampRevealBloom: "LampRevealBloom", breadcrumbTrail: "BreadcrumbTrail", dashEdge: "DashEdge", interactGlint: "InteractGlint" };
  const fake = (spec) => ({ complete: true, naturalWidth: spec.cell[0] * spec.frames, naturalHeight: spec.cell[1], src: spec.path });
  const owners = {};
  Object.keys(names).forEach((key) => {
    keptGame[key] = G.game[key];
    const o = new G.Game[names[key]]();
    Object.values(o).forEach((v) => {
      if (v instanceof G.Game.GuidanceSheet) v.setImage(fake(v.spec));
      if (v && v.constructor === Object && !(v instanceof G.Game.GuidanceSheet)) Object.values(v).forEach((w) => { if (w instanceof G.Game.GuidanceSheet) w.setImage(fake(w.spec)); });
    });
    G.game[key] = o;
    owners[key] = o;
  });
  let tNow = 0;
  Object.values(owners).forEach((o) => { o.clock = () => tNow; });
  const keptView = [G.viewW, G.viewH, G.viewRect, G.zoom];
  const keptTimers = state.cut;
  try {
    if (G.worldSource !== "tiles" || G.islandId !== "emberhold") fail("lamp lighting check needs the Emberhold tile world");
    if (G.LAMP.x !== cat.landmark.at.x || G.LAMP.y !== cat.landmark.at.y) fail("the catalog lamp spot " + JSON.stringify(cat.landmark.at) + " is not the tile world's lamp " + JSON.stringify({ x: G.LAMP.x, y: G.LAMP.y }));
    const shots = () => {
      const calls = [];
      const ctx = new Proxy({ globalAlpha: 1 }, {
        get(t, k) { if (k === "drawImage") return (img, ...a) => calls.push({ src: img && img.src, a }); return k in t ? t[k] : () => ({ addColorStop() {} }); },
        set(t, k, v) { t[k] = v; return true; }
      });
      G.entityList(state).forEach((e) => { try { e.draw(ctx); } catch (err) { /* other layers have no art in this context */ } });
      return calls.map((c) => c.src).filter((src) => /great_lamp(_fx)?\/v[12]\//.test(String(src)));
    };
    Object.assign(state, { mode: "play", shardsHeld: 5, quest: "gather" });
    state.flags.lampLit = false;
    state.cut = null;
    state.revealPan = null;
    state.enemies = [];
    Object.assign(state.player, { x: G.LAMP.x, y: G.LAMP.y + 30, px: G.LAMP.x, py: G.LAMP.y + 30, safeX: G.LAMP.x, safeY: G.LAMP.y + 30, hp: 40, maxHp: 40 });
    const near = G.nearestInteract();
    if (!near || near.kind !== "lamp") fail("the lamp is not the nearest interact beside it");
    if (G.actionFor(state, near).label !== "Place shards") fail("the lamp action is not Place shards with 5 shards");
    const names2 = (list) => list.map((src) => String(src).replace(/^.*\/guidance\//, ""));
    const lamp = owners.guidanceLandmark;
    const keptUnlitImg = lamp.unlit.image;
    const keptCrystal = G.drawLampCrystal;
    let crystal = 0;
    G.drawLampCrystal = function () { crystal += 1; };
    lamp.unlit.setImage(null);
    const stacked = names2(shots());
    G.drawLampCrystal = keptCrystal;
    lamp.unlit.setImage(keptUnlitImg);
    if (stacked.length) fail("when only the landmark failed, the lamp still drew " + stacked.join(", ") + " (glow and bloom must not stack on the old lamp)");
    if (!crystal) fail("the old lamp did not draw when only the landmark failed");
    const before = names2(shots());
    if (before.join() !== "great_lamp_fx/v1/ready_glow.png,great_lamp/v1/unlit.png") fail("with 5 shards the lamp drew " + before.join(", ") + " (want the ready glow under the unlit lamp)");
    state.shardsHeld = 4;
    const four = names2(shots());
    state.shardsHeld = 5;
    if (four.join() !== "great_lamp/v1/unlit.png") fail("with 4 shards the lamp drew " + four.join(", "));
    G.tryInteract();
    if (state.mode !== "cutscene") fail("Place shards did not start the lighting cutscene");
    G.update(0.5);
    const early = names2(shots());
    if (state.flags.lampLit || early.join() !== before.join()) fail("the lamp changed before the lighting applied: " + early.join(", "));
    G.update(0.8);
    if (!state.flags.lampLit) fail("the lighting did not apply after 1.3 s of cutscene");
    const lit = names2(shots());
    if (lit.join() !== "great_lamp_fx/v2/reveal_bloom.png,great_lamp/v1/lit_loop.png") fail("the moment it lit the lamp drew " + lit.join(", ") + " (want the bloom behind the lit lamp)");
    G.update(1.0);
    const fading = names2(shots());
    if (fading.join() !== lit.join()) fail("the bloom ended too soon: " + fading.join(", "));
    G.update(2.5);
    if (state.mode !== "play") fail("the cutscene did not hand back to play");
    const seen = [];
    for (let i = 0; i < 6; i++) {
      tNow = i * 0.25;
      const now = names2(shots());
      if (now.join() !== "great_lamp/v1/lit_loop.png") fail("the lit lamp afterwards drew " + now.join(", ") + " (no ready glow, no bloom)");
      seen.push(Math.floor(tNow * 4) % 4);
    }
    if (new Set(seen).size < 4) fail("the lit lamp did not run through its 4 frames");
    if (state.shardsHeld !== 0 || !state.player.shardstep) fail("the real lighting did not run (shards " + state.shardsHeld + ")");
    console.log("lamp lighting: ready glow + unlit.png -> Place shards -> cutscene -> bloom + lit_loop.png -> lit_loop.png through SF.entityList");
  } finally {
    Object.keys(names).forEach((key) => { G.game[key] = keptGame[key]; });
    state.cut = keptTimers;
  }
}

// Act 1 guidance art (v0.4.44): GuidanceLandmark, BreadcrumbTrail, DashEdge
// and InteractGlint, each one real-art visual in its own file, placed by
// js/data/field-guidance.js, with one attach point each.
function runGuidanceArtChecks() {
  const dir = "js/field/guidance/";
  const objects = {
    "guidance-landmark.js": { name: "GuidanceLandmark", key: "guidanceLandmark", site: "js/draw/entities.js", call: /\blandmark\.attach\s*\(/ },
    "lamp-ready-glow.js": { name: "LampReadyGlow", key: "lampReadyGlow", site: "js/draw/entities.js", call: /\breadyGlow\.attach\s*\(/ },
    "lamp-reveal-bloom.js": { name: "LampRevealBloom", key: "lampRevealBloom", site: "js/draw/entities.js", call: /\brevealBloom\.attach\s*\(/ },
    "breadcrumb-trail.js": { name: "BreadcrumbTrail", key: "breadcrumbTrail", site: "js/draw/entities.js", call: /\btrail\.attach\s*\(/ },
    "dash-edge.js": { name: "DashEdge", key: "dashEdge", site: "js/draw.js", call: /\bdashEdge\.attach\s*\(/ },
    "interact-glint.js": { name: "InteractGlint", key: "interactGlint", site: "js/draw/effects.js", call: /\bglint\.attach\s*\(/ }
  };
  const banned = /fillRect|strokeRect|clearRect|beginPath|lineTo|bezierCurveTo|quadraticCurveTo|createLinearGradient|createRadialGradient|createConicGradient|shadowBlur|shadowColor|globalCompositeOperation|putImageData|createImageData|createPattern|ellipse\s*\(|\barc\s*\(|\.fill\s*\(|\.stroke\s*\(|\.filter\b|fillStyle|strokeStyle|\.clip\s*\(/;
  const files = ["guidance-sheet.js"].concat(Object.keys(objects));
  for (const base of files) {
    const file = dir + base;
    if (!fs.existsSync(file)) fail("missing " + file);
    const src = fs.readFileSync(file, "utf8");
    if (/\bSF\./.test(src)) fail(file + " has an SF.* site");
    if (/^\s*function\s+\w+\s*\(/m.test(src)) fail(file + " has a free helper function");
    const hit = src.match(banned);
    if (hit) fail(file + " draws with code (" + hit[0] + ")");
    // Opacity fades only, and only in the one sheet blitter.
    if (base !== "guidance-sheet.js" && /globalAlpha/.test(src)) fail(file + " sets opacity itself");
  }
  const gameJs = fs.readFileSync("js/core/game.js", "utf8");
  const page = fs.readFileSync("index.html", "utf8");
  const worker = fs.readFileSync("sw.js", "utf8");
  const bootAt = page.indexOf("SF.boot();");
  const sheetAt = page.indexOf('src="' + dir + 'guidance-sheet.js"');
  if (!(sheetAt > page.indexOf('src="js/core/game.js"'))) fail("guidance-sheet.js loads before game.js");
  const dataAt = page.indexOf('src="js/data/field-guidance.js"');
  if (!(dataAt > page.indexOf('src="js/data/field-feel.js"'))) fail("field-guidance.js loads before field-feel.js");
  if (!worker.includes('importScripts("js/data/field-guidance.js")')) fail("sw.js does not read guidance art from the catalog");
  if (!worker.includes('"js/data/field-guidance.js"') || !worker.includes('"' + dir + 'guidance-sheet.js"')) fail("precache omits guidance code");
  for (const base of Object.keys(objects)) {
    const o = objects[base];
    const at = page.indexOf('src="' + dir + base + '"');
    if (!(at > sheetAt && at < bootAt)) fail(base + " loads out of order");
    if (!worker.includes('"' + dir + base + '"')) fail("precache omits " + base);
    if (!fs.readFileSync(dir + base, "utf8").includes("Game." + o.name + " = " + o.name)) fail(base + " does not publish on the Game root");
    if (new RegExp("\\." + o.key + "\\.attach").test(gameJs)) fail("Game attaches " + o.name);
    const sites = [];
    for (const full of walkJs("js")) {
      fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => { if (o.call.test(line)) sites.push(full + ":" + (i + 1)); });
    }
    if (sites.length !== 1 || sites[0].indexOf(o.site + ":") !== 0) fail(o.name + " attach sites were " + sites.join(", "));
  }

  // The catalog: every sheet on disk, sized cell x frames, and precached.
  const dataFile = "js/data/field-guidance.js";
  const dbox = { window: null, self: null };
  dbox.window = dbox;
  dbox.self = dbox;
  vm.runInContext(fs.readFileSync(dataFile, "utf8"), vm.createContext(dbox), { filename: dataFile });
  const cat = dbox.SF && dbox.SF.FieldFeelData && dbox.SF.FieldFeelData.guidance;
  if (!cat || !cat.art || !Array.isArray(cat.precache)) fail("guidance catalog missing");
  if (cat.art.great_lamp_fx.sheets.reveal_bloom.path !== "assets/field/guidance/great_lamp_fx/v2/reveal_bloom.png") fail("reveal bloom is not on v2");
  if (cat.art.great_lamp_fx.sheets.ready_glow.path !== "assets/field/guidance/great_lamp_fx/v1/ready_glow.png") fail("ready glow is not on v1");
  if (!fs.existsSync("assets/field/guidance/great_lamp_fx/v1/reveal_bloom.png")) fail("reveal bloom v1 was not kept beside v2");
  if (cat.art.breadcrumb_light.version !== "v2") fail("breadcrumb lights are not on v2");
  if (!fs.existsSync("assets/field/guidance/breadcrumb_light/v1/lit.png")) fail("breadcrumb v1 was not kept beside v2");
  const sizes = {};
  const expected = [];
  for (const id of Object.keys(cat.art)) {
    for (const name of Object.keys(cat.art[id].sheets)) {
      const sh = cat.art[id].sheets[name];
      if (!fs.existsSync(sh.path)) fail("missing " + sh.path);
      const png = fs.readFileSync(sh.path);
      const w = png.readUInt32BE(16);
      const h = png.readUInt32BE(20);
      if (w !== sh.cell[0] * sh.frames || h !== sh.cell[1]) fail(sh.path + " is " + w + "x" + h + ", catalog says " + sh.cell + " x" + sh.frames);
      if (worker.includes('"' + sh.path + '"')) fail("sw.js hard-codes " + sh.path);
      sizes[sh.path] = { w, h };
      expected.push(sh.path);
    }
  }
  if (expected.length !== cat.precache.length || expected.some((p) => cat.precache.indexOf(p) < 0)) fail("guidance precache is not exactly the catalog sheets");
  if (cat.breadcrumbs.points.length < 10 || cat.breadcrumbs.points.length > 14) fail("expected about 12 breadcrumb lights");
  const teach = cat.dashEdges.points.find((p) => p.id === "teach-gap");
  if (!teach || teach.x !== 1974 || teach.y !== 280 || teach.sheet !== "ns") fail("teach-gap dash edge is not the ns strip at (1974,280)");
  const loops = ["great_lamp/lit_loop", "great_lamp_fx/ready_glow", "breadcrumb_light/lit", "dash_edge/ns", "interact_glint/glint"].map((k) => {
    const [id, name] = k.split("/");
    const sh = cat.art[id].sheets[name];
    return sh.frames / sh.fps;
  });
  if (new Set(loops.map((x) => x.toFixed(3))).size !== loops.length) fail("guidance loops share a length: " + loops.join(", "));

  // Placement: every breadcrumb light stands beside the road, not on it:
  // its tile is off the paths layer, it is not in a collision tile, and a
  // road tile is within a short step. Spaced out so the trail reads as a trail.
  const tmj = JSON.parse(fs.readFileSync("js/content/maps/emberhold.tmj", "utf8"));
  const layer = (name) => tmj.layers.find((l) => l.name === name).data;
  const pathTiles = layer("paths");
  const blockTiles = layer("collision");
  const tilesW = tmj.width;
  const tileAt = (data, x, y) => {
    const i = Math.floor(x / tmj.tilewidth);
    const j = Math.floor(y / tmj.tileheight);
    return i >= 0 && j >= 0 && i < tilesW && j < tmj.height ? data[j * tilesW + i] : 0;
  };
  const roadNear = (x, y, reachPx) => {
    let best = Infinity;
    for (let dy = -reachPx; dy <= reachPx; dy += 8) {
      for (let dx = -reachPx; dx <= reachPx; dx += 8) {
        if (tileAt(pathTiles, x + dx, y + dy) > 0) best = Math.min(best, Math.hypot(dx, dy));
      }
    }
    return best;
  };
  cat.breadcrumbs.points.forEach((pt, i) => {
    if (tileAt(pathTiles, pt.x, pt.y) > 0) fail("breadcrumb " + i + " stands on the road at (" + pt.x + "," + pt.y + ")");
    if (tileAt(blockTiles, pt.x, pt.y) > 0) fail("breadcrumb " + i + " stands in a blocked tile at (" + pt.x + "," + pt.y + ")");
    const near = roadNear(pt.x, pt.y, 32);
    if (!(near <= 32)) fail("breadcrumb " + i + " is not beside the road (" + pt.x + "," + pt.y + ")");
    if (i > 0 && Math.hypot(pt.x - cat.breadcrumbs.points[i - 1].x, pt.y - cat.breadcrumbs.points[i - 1].y) < 24) fail("breadcrumb " + i + " is stacked on the one before");
  });
  if (!(roadNear(1974, 280, 32) <= 32) && tileAt(pathTiles, 1974, 280) === 0) fail("the teach-gap edge is nowhere near the road");
  if (!cat.precache.some((p2) => /great_lamp\/v1\/lit\.png$/.test(p2))) fail("great_lamp lit.png is shipped but not in the precache");
  if (!cat.landmark.at || cat.landmark.at.x !== 1616 || cat.landmark.at.y !== 192 || cat.landmark.world !== "tiles") fail("landmark row does not carry the lamp spot");

  // Runtime: a vm page with the Game root, fake images and a recording ctx.
  const box = { console, Math, Date, Promise, Object, Array, JSON, Error, performance: { now: () => 0 } };
  box.window = box;
  box.self = box;
  const ctxBox = vm.createContext(box);
  const root = ["js/main.js", "js/core/visual-object.js", "js/core/game.js", "js/core/scene-router.js",
    "js/data/battle-backdrops.js", "js/battle/battle-backdrop.js", "js/data/battle-foes.js", "js/battle/battle-foe-sprite.js"];
  for (const file of root) vm.runInContext(fs.readFileSync(file, "utf8"), ctxBox, { filename: file });
  const S = box.SF;
  S.FieldFeelData = S.FieldFeelData || {};
  vm.runInContext(fs.readFileSync(dataFile, "utf8"), ctxBox, { filename: dataFile });
  for (const base of files) vm.runInContext(fs.readFileSync(dir + base, "utf8"), ctxBox, { filename: dir + base });
  const loads = [];
  let deliver = true;
  S.AssetLoader = {
    image: (url) => {
      if (sizes[url]) loads.push(url);
      const sz = sizes[url];
      return Promise.resolve(deliver && sz ? { complete: true, naturalWidth: sz.w, naturalHeight: sz.h, src: url } : null);
    }
  };
  S.LAMP = { x: 1616, y: 192 };
  S.worldSource = "tiles";
  S.islandId = "emberhold";
  S.state = { camX: 1616, camY: 192, flags: {} };
  S.viewW = 844;
  S.viewH = 390;
  S.zoom = 1;
  S.viewRect = (pad) => ({ l: S.state.camX - 422 - pad, r: S.state.camX + 422 + pad, t: S.state.camY - 195 - pad, b: S.state.camY + 195 + pad });
  // calm() (flash safety, on by default) must not freeze the guidance.
  S.calm = () => true;
  S.lampFlareAmt = () => 0;
  const errors = [];
  const realError = console.error;
  box.console = Object.assign({}, console, { error: (...a) => errors.push(a.join(" ")) });
  const game = new S.Game();
  box.console = console;
  for (const o of Object.values(objects)) {
    if (!(game[o.key] instanceof S.Game[o.name])) fail("Game did not build " + o.name);
    if (game[o.key]._attached) fail(o.name + " was attached at construction");
  }
  if (errors.length) fail("Game.init logged: " + errors[0]);
  // Every sheet a placement uses loads once; east.png waits for an
  // east-west dash edge row.
  const used = expected.filter((p) => !/dash_edge\/v1\/east\.png$/.test(p) || cat.dashEdges.points.some((q) => q.sheet === "east"));
  if (loads.length !== used.length || used.some((p) => loads.indexOf(p) < 0)) fail("guidance loaded " + loads.join(", ") + "; placements use " + used.join(", "));
  const rec = () => {
    const calls = [];
    const c = { globalAlpha: 1, _stack: [] };
    c.save = () => c._stack.push(c.globalAlpha);
    c.restore = () => { c.globalAlpha = c._stack.pop(); };
    c.drawImage = (img, sx, sy, sw, sh, dx, dy, dw, dh) => calls.push({ src: img.src, sx, sy, sw, sh, dx, dy, dw, dh, a: c.globalAlpha });
    c.calls = calls;
    return c;
  };
  const lm = game.guidanceLandmark;
  const glow = game.lampReadyGlow;
  const bloom = game.lampRevealBloom;
  const trail = game.breadcrumbTrail;
  const edge = game.dashEdge;
  const glint = game.interactGlint;
  // Before the art loads every object stands down, so the old look draws.
  let c = rec();
  if (lm.draw(c, false) || glow.draw(c, false) || bloom.draw(c) || edge.draw(c) || trail.entries([]) || glint.draw(c, { kind: "npc", ref: {} }, 0, 0, null)) {
    fail("guidance drew before its art loaded");
  }
  return Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => {
    if (!lm.ready() || !glow.ready() || !bloom.ready() || !trail.ready() || !edge.ready() || !glint.ready()) fail("guidance art did not become ready");
    let t = 0;
    [lm, glow, bloom, trail, edge, glint].forEach((o) => { o.clock = () => t; });
    // Landmark: unlit until lit, anchor (24,111) on the lamp, ember loop at 4 fps.
    c = rec();
    if (!lm.draw(c, false)) fail("landmark did not draw");
    let d = c.calls[0];
    if (!/great_lamp\/v1\/unlit\.png$/.test(d.src) || d.dx !== 1616 - 24 || d.dy !== 192 - 111 || d.dw !== 48 || d.dh !== 112) fail("unlit lamp drew wrong: " + JSON.stringify(d));
    t = 0.26;
    c = rec();
    lm.draw(c, true);
    d = c.calls[0];
    if (!/lit_loop\.png$/.test(d.src) || d.sx !== 48) fail("lit lamp did not loop at 4 fps: " + JSON.stringify(d));
    S.lampFlareAmt = () => 0.5;
    c = rec();
    lm.draw(c, false);
    if (!/lit_loop\.png$/.test(c.calls[0].src)) fail("lamp did not show lit during the flare");
    S.lampFlareAmt = () => 0;
    S.reduceMotion = true;
    c = rec();
    lm.draw(c, true);
    if (c.calls[0].sx !== 0 || !/great_lamp\/v1\/lit\.png$/.test(c.calls[0].src)) fail("reduced motion did not show the still lit lamp (t = 0.26 would be loop frame 1)");
    S.reduceMotion = false;
    // matchMedia is the second reduced-motion source; a throwing one reads as motion on.
    box.matchMedia = () => ({ matches: true });
    c = rec();
    lm.draw(c, true);
    if (!/great_lamp\/v1\/lit\.png$/.test(c.calls[0].src) || c.calls[0].sx !== 0) fail("the system reduced-motion setting did not hold the lamp still");
    box.matchMedia = () => { throw new Error("no matchMedia"); };
    c = rec();
    lm.draw(c, true);
    if (!/lit_loop\.png$/.test(c.calls[0].src) || c.calls[0].sx !== 48) fail("a failing matchMedia stopped the lamp loop");
    box.matchMedia = undefined;
    // World and spot gates: the code-world fallback and a lamp that is not on the catalog's spot stand everything down.
    S.worldSource = "code";
    if (lm.draw(rec(), true) || edge.draw(rec()) || trail.entries([])) fail("tile-world guidance drew on the code world");
    S.worldSource = "tiles";
    S.LAMP = { x: 230, y: -200 };
    if (lm.draw(rec(), true)) fail("the landmark drew away from the game's lamp");
    S.LAMP = { x: 1616, y: 192 };
    S.islandId = "cinderveil";
    if (lm.draw(rec(), true) || edge.draw(rec()) || trail.entries([])) fail("Emberhold guidance drew on Cinderveil");
    S.islandId = "emberhold";
    // Ready glow: under the lamp at 5 shards (quest gather), hidden at 4, once lit, and on another quest step.
    S.QUEST_SHARDS = 5;
    S.state = Object.assign(S.state, { quest: "gather", shardsHeld: 5, mode: "play", cut: null });
    t = 0.7;
    c = rec();
    if (!glow.draw(c, false)) fail("the ready cue did not show at 5 shards");
    d = c.calls[0];
    if (!/great_lamp_fx\/v1\/ready_glow\.png$/.test(d.src) || d.dx !== 1616 - 32 || d.dy !== 192 - 31 || d.dw !== 64 || d.dh !== 32 || d.sx !== 64) fail("ready glow drew wrong (frame 1 at 2.5 fps, anchor on the lamp): " + JSON.stringify(d));
    S.state.shardsHeld = 4;
    if (glow.draw(rec(), false)) fail("the ready cue showed at 4 shards");
    S.state.shardsHeld = 5;
    if (glow.draw(rec(), true)) fail("the ready cue stayed after the lamp was lit");
    S.state.quest = "stirring";
    if (glow.draw(rec(), false)) fail("the ready cue showed after the quest moved on");
    S.state.quest = "gather";
    S.reduceMotion = true;
    c = rec();
    glow.draw(c, false);
    if (c.calls[0].sx !== 0) fail("reduced motion did not hold the ready glow on frame 0");
    S.reduceMotion = false;
    S.worldSource = "code";
    if (glow.draw(rec(), false) || bloom.draw(rec())) fail("the lamp add-ons drew on the code world");
    S.worldSource = "tiles";
    // Reveal bloom: opacity follows the reveal flare and the lighting cutscene, centred on the flame (24,20 in the lamp cell), nothing else.
    S.lampFlareAmt = () => 0;
    if (bloom.draw(rec())) fail("the bloom drew with no flare");
    S.lampFlareAmt = () => 0.5;
    c = rec();
    if (!bloom.draw(c)) fail("the bloom did not draw in the reveal flare");
    d = c.calls[0];
    if (!/great_lamp_fx\/v2\/reveal_bloom\.png$/.test(d.src) || d.dx !== 1616 + 24 - 24 - 48 || d.dy !== 192 + 20 - 111 - 48 || d.dw !== 96 || d.dh !== 96 || Math.abs(d.a - 0.5) > 1e-9) fail("bloom drew wrong: " + JSON.stringify(d));
    S.lampFlareAmt = () => 0;
    const L = cat.revealBloom.lighting;
    S.state.mode = "cutscene";
    const bloomAt = (cutT) => { S.state.cut = { t: cutT }; const r = rec(); bloom.draw(r); return r.calls.length ? r.calls[0].a : 0; };
    if (bloomAt(L.atS - 0.1) !== 0) fail("the bloom showed before the lamp lit");
    if (Math.abs(bloomAt(L.atS + L.riseS / 2) - 0.5) > 1e-9) fail("the bloom did not rise");
    if (bloomAt(L.atS + L.riseS + L.holdS / 2) !== 1) fail("the bloom did not hold");
    const mid = bloomAt(L.atS + L.riseS + L.holdS + L.fadeS / 2);
    if (!(mid > 0.45 && mid < 0.55)) fail("the bloom did not fade (" + mid + ")");
    if (bloomAt(L.atS + L.riseS + L.holdS + L.fadeS + 0.1) !== 0) fail("the bloom did not end");
    S.state.mode = "play";
    S.state.cut = null;
    S.reduceMotion = true;
    S.lampFlareAmt = () => 1;
    c = rec();
    bloom.draw(c);
    if (c.calls[0].a !== 1 || c.calls[0].sx !== 0) fail("the bloom under reduced motion should still show, one frame");
    S.reduceMotion = false;
    S.lampFlareAmt = () => 0;
    // Trail: only lights in view, out of step with each other.
    S.state.camX = 1616;
    S.state.camY = 192;
    const list = [];
    const n = trail.entries(list);
    const inView = cat.breadcrumbs.points.filter((p) => Math.abs(p.x - 1616) <= 446 && p.y >= 192 - 219 && p.y <= 192 + 235).length;
    if (n !== inView || list.length !== n || !n) fail("trail added " + n + " lights, " + inView + " are in view");
    t = 0;
    c = rec();
    list.forEach((e) => e.draw(c));
    if (new Set(c.calls.map((x) => x.sx)).size < 2) fail("breadcrumb lights flicker in step");
    if (!c.calls.every((x) => /breadcrumb_light\/v2\/lit\.png$/.test(x.src) && x.dw === 16 && x.a === 1)) fail("breadcrumbs did not draw v2 lit cells");
    S.reduceMotion = true;
    const still = [];
    trail.entries(still);
    c = rec();
    still.forEach((e) => e.draw(c));
    if (!c.calls.every((x) => x.sx === 0)) fail("reduced motion did not hold the breadcrumb frame");
    S.reduceMotion = false;
    // Dash edge: the ns strip centred on (1974,280), 3 fps.
    t = 0.4;
    c = rec();
    if (edge.draw(c) !== 1) fail("dash edge did not draw once");
    d = c.calls[0];
    if (!/dash_edge\/v1\/ns\.png$/.test(d.src) || d.dx !== 1974 - 8 || d.dy !== 280 - 16 || d.sx !== 16 || d.dw !== 16 || d.dh !== 32) fail("dash edge drew wrong: " + JSON.stringify(d));
    S.reduceMotion = true;
    c = rec();
    if (edge.draw(c) !== 1 || c.calls[0].sx !== 0) fail("reduced motion did not hold the dash edge on frame 0 (t = 0.4 is pulse frame 1)");
    S.reduceMotion = false;
    // Glint: fades in over fadeInS above the thing, owns the hint, resets on a new target.
    const npc = { id: "maren" };
    t = 10;
    c = rec();
    if (!glint.draw(c, { kind: "npc", ref: npc }, 1088, 288, { x: 1060, y: 300 })) fail("glint did not take the hint");
    if (c.calls.length && c.calls[0].a > 0.01) fail("glint did not start faded out");
    t = 10 + cat.glint.fadeInS / 2;
    c = rec();
    glint.draw(c, { kind: "npc", ref: npc }, 1088, 288, { x: 1060, y: 300 });
    d = c.calls[0];
    if (!d || Math.abs(d.a - 0.5) > 0.02 || d.dy !== 288 - cat.glint.liftPx.npc - 8 || d.dx !== 1088 - 8) fail("glint half-fade or lift wrong: " + JSON.stringify(d));
    t = 11;
    c = rec();
    glint.draw(c, { kind: "npc", ref: npc }, 1088, 288, { x: 1060, y: 300 });
    if (c.calls[0].a !== 1) fail("glint did not finish its fade");
    c = rec();
    glint.draw(c, { kind: "text", ref: { id: "stone" } }, 900, 900, { x: 880, y: 900 });
    if (c.calls.length && c.calls[0].a > 0.01) fail("glint did not fade in again on a new target");
    c = rec();
    if (!glint.draw(c, { kind: "npc", ref: npc }, 1088, 288, { x: 1088, y: 290 }) || c.calls.length) fail("glint drew while standing on the thing");
    if (!glint.draw(rec(), null, 0, 0, null)) fail("glint gave the hint back with nothing in reach");
    // t = 11.2 is loop frame 1 at 8 fps (frame 0 at t = 11), so a still glint here is a real check.
    t = 11;
    glint.draw(rec(), { kind: "lamp", ref: S.LAMP }, 1616, 192, { x: 1600, y: 220 });
    t = 11.2;
    c = rec();
    glint.draw(c, { kind: "lamp", ref: S.LAMP }, 1616, 192, { x: 1600, y: 220 });
    if (!c.calls[0] || c.calls[0].sx !== 16) fail("the glint loop was not on frame 1 at t = 11.2, so the reduced check proves nothing");
    S.reduceMotion = true;
    c = rec();
    glint.draw(c, { kind: "lamp", ref: S.LAMP }, 1616, 192, { x: 1600, y: 220 });
    if (!c.calls[0] || c.calls[0].a !== 1 || c.calls[0].sx !== 0) fail("reduced motion glint should be still (frame 0) and fully shown");
    S.reduceMotion = false;
    // A catalog row that is missing stands the object down and says so.
    const gcat = S.FieldFeelData.guidance;
    const missing = [["landmark", "GuidanceLandmark"], ["readyGlow", "LampReadyGlow"], ["revealBloom", "LampRevealBloom"], ["breadcrumbs", "BreadcrumbTrail"], ["dashEdges", "DashEdge"], ["glint", "InteractGlint"]];
    missing.forEach(([row, name]) => {
      const keep = gcat[row];
      delete gcat[row];
      const logged = [];
      box.console = Object.assign({}, console, { error: (...a) => logged.push(a.join(" ")) });
      const o = new S.Game[name]();
      box.console = console;
      gcat[row] = keep;
      if (!logged.some((m) => m.indexOf(name) === 0 && /no \w+ row/.test(m))) fail(name + " did not log a missing catalog row");
      const dead = name === "GuidanceLandmark" ? o.draw(rec(), true)
        : name === "LampReadyGlow" ? o.draw(rec(), false)
        : name === "LampRevealBloom" ? (S.lampFlareAmt = () => 1, o.draw(rec()))
        : name === "BreadcrumbTrail" ? o.entries([])
        : name === "DashEdge" ? o.draw(rec())
        : o.draw(rec(), { kind: "npc", ref: npc }, 0, 0, null);
      if (dead || o.ready()) fail(name + " drew with no catalog row");
    });
    // Every sheet that fails to load stands its object down (old look stays) and logs once per sheet.
    deliver = false;
    const failing = [new S.Game.GuidanceLandmark(), new S.Game.BreadcrumbTrail(), new S.Game.DashEdge(), new S.Game.InteractGlint(), new S.Game.LampReadyGlow(), new S.Game.LampRevealBloom()];
    const failLog = [];
    box.console = Object.assign({}, console, { error: (...a) => failLog.push(a.join(" ")) });
    return Promise.all(failing.map((o) => o.loadReady())).then(() => Promise.resolve()).then(() => {
      box.console = console;
      if (failing.some((o) => o.ready())) fail("an object was ready after its load failed");
      if (failLog.length < 6 || !failLog.every((m) => /did not load/.test(m))) fail("a failed sheet load was not reported: " + failLog.join(" | "));
      if (failing[0].draw(rec(), true) || failing[1].entries([]) || failing[2].draw(rec()) || failing[3].draw(rec(), { kind: "npc", ref: npc }, 0, 0, null) || failing[4].draw(rec(), false) || (S.lampFlareAmt = () => 1, failing[5].draw(rec()))) fail("an object drew after its sheet failed to load");
      console.log("guidance art ok: " + expected.length + " sheets, " + cat.breadcrumbs.points.length + " lights, loops " + loops.map((x) => x.toFixed(2)).join("/") + " s");
    });
  });
}

// __END_GUIDANCE__
