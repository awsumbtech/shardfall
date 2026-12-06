#!/usr/bin/env node
// Checks a GitHub Pages _site tree:
//   1. Every assets/ui file the game loads is present and non-empty.
//   2. Every catalog precache path (battle backdrops, battle foes, field
//      guidance) and every path in the sw.js SHELL list is present.
//   3. Nothing under assets/ other than assets/ui/, assets/battle/,
//      assets/field/, and assets/atlas/ was published.
// Kenmi source art stays private. Atlas files come from the packer, not this tree.
//
//   node tools/check-site.mjs --assemble --workflow
//     Assemble a local _site the same way the Pages workflow does, then check it.
//   node tools/check-site.mjs --site _site
//     Inspect an existing _site directory (used in pages.yml after assembly).
//   node tools/check-site.mjs --site _site --workflow
//     Also assert pages.yml still copies assets/ui/, assets/battle/, and
//     assets/field/ and runs this check.

import fs from "fs";
import path from "path";
import vm from "node:vm";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED = [
  "assets/ui/choicebox-panel.png",
  "assets/ui/choice-cursor.png"
];
const ALLOWED_ASSET_DIRS = ["assets/ui", "assets/battle", "assets/field", "assets/atlas"];
const ASSET_REF = /(?:["'`])(assets\/ui\/[^"'`\s?]+)/g;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function fail(message) {
  console.error("check-site: " + message);
  process.exitCode = 1;
}

function parseArgs(argv) {
  const opts = { site: null, assemble: false, workflow: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--assemble") opts.assemble = true;
    else if (arg === "--workflow") opts.workflow = true;
    else if (arg === "--site") {
      opts.site = argv[++i];
      if (!opts.site) {
        fail("--site needs a directory");
        process.exit(1);
      }
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      fail("unknown argument " + arg);
      process.exit(1);
    }
  }
  return opts;
}

function walkFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, acc);
    else if (entry.isFile()) acc.push(full);
  }
  return acc;
}

function collectBackdropPrecache() {
  const file = path.join(ROOT, "js/data/battle-backdrops.js");
  if (!fs.existsSync(file)) {
    fail("missing js/data/battle-backdrops.js");
    return [];
  }
  const box = {};
  box.window = box;
  box.self = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(file, "utf8"), box, { filename: file });
  const data = box.SF && box.SF.BattleBackdropData;
  const list = (data && data.precache) || [];
  if (!Array.isArray(list)) {
    fail("battle backdrop catalog precache is missing");
    return [];
  }
  return list;
}

function collectFoePrecache() {
  const file = path.join(ROOT, "js/data/battle-foes.js");
  if (!fs.existsSync(file)) {
    fail("missing js/data/battle-foes.js");
    return [];
  }
  const box = {};
  box.window = box;
  box.self = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(file, "utf8"), box, { filename: file });
  const data = box.SF && box.SF.BattleFoeData;
  const list = (data && data.precache) || [];
  if (!Array.isArray(list)) {
    fail("battle foe catalog precache is missing");
    return [];
  }
  return list;
}

function collectGuidancePrecache() {
  const file = path.join(ROOT, "js/data/field-guidance.js");
  if (!fs.existsSync(file)) {
    fail("missing js/data/field-guidance.js");
    return [];
  }
  const box = {};
  box.window = box;
  box.self = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(file, "utf8"), box, { filename: file });
  const data = box.SF && box.SF.FieldFeelData && box.SF.FieldFeelData.guidance;
  const list = (data && data.precache) || [];
  if (!Array.isArray(list) || !list.length) {
    fail("field guidance catalog precache is missing");
    return [];
  }
  return list;
}

function collectSwShell() {
  const file = path.join(ROOT, "sw.js");
  if (!fs.existsSync(file)) {
    fail("missing sw.js");
    return [];
  }
  const text = fs.readFileSync(file, "utf8");
  const block = text.match(/\bvar SHELL = \[([\s\S]*?)\];/);
  if (!block) {
    fail("sw.js has no SHELL list");
    return [];
  }
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function collectGameUiAssets() {
  const found = new Set(REQUIRED);
  const roots = [
    path.join(ROOT, "js"),
    path.join(ROOT, "css"),
    path.join(ROOT, "index.html"),
    path.join(ROOT, "sw.js")
  ];
  const files = [];
  for (const start of roots) {
    const stat = fs.statSync(start);
    if (stat.isDirectory()) walkFiles(start, files);
    else files.push(start);
  }
  for (const file of files) {
    if (!/\.(js|css|html|mjs)$/.test(file) && path.basename(file) !== "sw.js") continue;
    const text = fs.readFileSync(file, "utf8");
    ASSET_REF.lastIndex = 0;
    let match;
    while ((match = ASSET_REF.exec(text))) found.add(match[1]);
  }
  return [...found].sort();
}

function assembleSite(dest) {
  // Mirrors the "Assemble site" step in .github/workflows/pages.yml.
  // Does not pack private atlases; those land in assets/atlas/ later in CI.
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const file of ["index.html", "sw.js", "manifest.webmanifest"]) {
    fs.copyFileSync(path.join(ROOT, file), path.join(dest, file));
  }
  for (const dir of ["css", "js", "icons"]) {
    fs.cpSync(path.join(ROOT, dir), path.join(dest, dir), { recursive: true });
  }
  const uiSrc = path.join(ROOT, "assets", "ui");
  const uiDest = path.join(dest, "assets", "ui");
  if (!fs.existsSync(uiSrc)) {
    fail("source assets/ui/ is missing; cannot assemble the site");
    return;
  }
  fs.mkdirSync(uiDest, { recursive: true });
  fs.cpSync(uiSrc, uiDest, { recursive: true });
  const battleSrc = path.join(ROOT, "assets", "battle");
  const battleDest = path.join(dest, "assets", "battle");
  if (!fs.existsSync(battleSrc)) {
    fail("source assets/battle/ is missing; cannot assemble the site");
    return;
  }
  fs.mkdirSync(battleDest, { recursive: true });
  fs.cpSync(battleSrc, battleDest, { recursive: true });
  const fieldSrc = path.join(ROOT, "assets", "field");
  const fieldDest = path.join(dest, "assets", "field");
  if (!fs.existsSync(fieldSrc)) {
    fail("source assets/field/ is missing; cannot assemble the site");
    return;
  }
  fs.mkdirSync(fieldDest, { recursive: true });
  fs.cpSync(fieldSrc, fieldDest, { recursive: true });
  console.log("check-site: assembled " + dest);
}

function checkSite(dest) {
  const site = path.resolve(dest);
  if (!fs.existsSync(site) || !fs.statSync(site).isDirectory()) {
    fail("site directory is missing: " + dest);
    return;
  }

  const needed = collectGameUiAssets().concat(collectBackdropPrecache()).concat(collectFoePrecache()).concat(collectGuidancePrecache()).concat(collectSwShell());
  const seen = new Set();
  const unique = needed.filter((rel) => (seen.has(rel) ? false : seen.add(rel)));
  console.log("check-site: published game assets: " + unique.join(", "));
  for (const rel of unique) {
    const file = path.join(site, rel);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      fail("missing published file " + rel);
      continue;
    }
    const stat = fs.statSync(file);
    if (stat.size <= 0) {
      fail("published file is empty " + rel);
      continue;
    }
    if (rel.endsWith(".png")) {
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      fs.closeSync(fd);
      if (!buf.equals(PNG_MAGIC)) fail("published file is not a PNG " + rel);
    }
    console.log("check-site: ok " + rel + " (" + stat.size + " bytes)");
  }

  const assetsRoot = path.join(site, "assets");
  if (fs.existsSync(assetsRoot)) {
    const published = walkFiles(assetsRoot);
    for (const file of published) {
      const rel = path.relative(site, file).split(path.sep).join("/");
      const allowed = ALLOWED_ASSET_DIRS.some((dir) => rel === dir || rel.startsWith(dir + "/"));
      if (!allowed) fail("published asset outside assets/ui/, assets/battle/, assets/field/, and assets/atlas/: " + rel);
    }
    for (const entry of fs.readdirSync(assetsRoot, { withFileTypes: true })) {
      const rel = "assets/" + entry.name;
      if (entry.isDirectory() && !ALLOWED_ASSET_DIRS.includes(rel)) {
        fail("published asset folder outside assets/ui/, assets/battle/, assets/field/, and assets/atlas/: " + rel);
      }
      if (entry.isFile()) fail("published asset outside assets/ui/, assets/battle/, assets/field/, and assets/atlas/: " + rel);
    }
  }
}

function checkWorkflow() {
  const file = path.join(ROOT, ".github/workflows/pages.yml");
  if (!fs.existsSync(file)) {
    fail("missing .github/workflows/pages.yml");
    return;
  }
  const yaml = fs.readFileSync(file, "utf8");
  if (!/mkdir -p _site\/assets\/ui/.test(yaml) || !/cp -r assets\/ui\/\. _site\/assets\/ui\//.test(yaml)) {
    fail("pages.yml Assemble site does not copy assets/ui/ into _site/assets/ui/");
  } else {
    console.log("check-site: pages.yml copies assets/ui/");
  }
  if (!/mkdir -p _site\/assets\/battle/.test(yaml) || !/cp -r assets\/battle\/\. _site\/assets\/battle\//.test(yaml)) {
    fail("pages.yml Assemble site does not copy assets/battle/ into _site/assets/battle/");
  } else {
    console.log("check-site: pages.yml copies assets/battle/");
  }
  if (!/mkdir -p _site\/assets\/field/.test(yaml) || !/cp -r assets\/field\/\. _site\/assets\/field\//.test(yaml)) {
    fail("pages.yml Assemble site does not copy assets/field/ into _site/assets/field/");
  } else {
    console.log("check-site: pages.yml copies assets/field/");
  }
  // The copy must not be a broader assets/ copy that would publish Kenmi art.
  const copyLines = yaml.split("\n").filter((line) => /cp\s/.test(line) && /assets/.test(line));
  for (const line of copyLines) {
    if (/assets\/ui/.test(line)) continue;
    if (/assets\/battle/.test(line)) continue;
    if (/assets\/field/.test(line)) continue;
    if (/assets\/atlas/.test(line)) continue;
    if (/--assets/.test(line)) continue; // packer input, not a site copy
    fail("pages.yml copies more of assets/ than assets/ui/, assets/battle/, and assets/field/: " + line.trim());
  }
  if (!/node tools\/check-site\.mjs/.test(yaml)) {
    fail("pages.yml does not run tools/check-site.mjs after assembly");
  } else {
    console.log("check-site: pages.yml runs tools/check-site.mjs");
  }
}

function main() {
  process.chdir(ROOT);
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node tools/check-site.mjs [--assemble] [--site DIR] [--workflow]");
    return;
  }
  const dest = opts.site ? path.resolve(opts.site) : path.join(ROOT, "_site");
  if (opts.assemble) assembleSite(dest);
  else if (!opts.site && !opts.workflow) {
    fail("pass --assemble, --site DIR, and/or --workflow");
    process.exit(1);
  }
  if (opts.assemble || opts.site) checkSite(dest);
  if (opts.workflow) checkWorkflow();
  if (process.exitCode) {
    console.error("check-site: FAIL");
    process.exit(process.exitCode);
  }
  console.log("check-site: PASS");
}

main();
