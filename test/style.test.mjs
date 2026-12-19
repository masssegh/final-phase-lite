import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { paletteFromPixels, paletteOfFiles } from "../lib/style.mjs";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("the background is the common colour, the text is the one that contrasts with it, the accent is the vivid one", () => {
  const px = [];
  for (let i = 0; i < 700; i++) px.push([16, 24, 32]); // dark blue-grey, most of the picture
  for (let i = 0; i < 250; i++) px.push([250, 250, 245]); // white text
  for (let i = 0; i < 50; i++) px.push([255, 122, 26]); // orange accent
  const p = paletteFromPixels(px);
  assert.equal(p.background, "#101820");
  // White text is the light colour that contrasts with the dark background.
  assert.ok(parseInt(p.foreground.slice(1, 3), 16) > 200, p.foreground);
  assert.equal(p.dark, true);
  assert.match(p.accent, /^#/);
  assert.equal(p.accent.toLowerCase(), "#ff7a1a");
});

test("a light reference gets a dark text colour", () => {
  const px = [];
  for (let i = 0; i < 800; i++) px.push([245, 240, 235]);
  for (let i = 0; i < 200; i++) px.push([20, 20, 20]);
  const p = paletteFromPixels(px);
  assert.equal(p.dark, false);
  assert.equal(p.foreground, "#141414");
});

test("nothing readable gives no palette", () => {
  assert.equal(paletteFromPixels([]), null);
});

test("pictures on disk are read with FFmpeg", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "style-"));
  try {
    const img = path.join(dir, "a.png");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x102030:s=120x120", "-frames:v", "1", img]);
    const p = await paletteOfFiles([img]);
    // The picture is decoded to pixels, so the colour is close to the source, not always exact.
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(p.background.slice(i, i + 2), 16));
    assert.ok(Math.abs(r - 0x10) <= 4 && Math.abs(g - 0x20) <= 4 && Math.abs(b - 0x30) <= 4, p.background);
    assert.equal(p.dark, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the composition declares the reference's colours, and the writer is told to use them", async () => {
  const { assemble } = await import("../lib/team.mjs");
  const palette = { background: "#101820", foreground: "#f0f0f0", accent: "#ff7a1a", dark: true };
  const html = assemble({ title: "t", duration: 2, parts: [{ start: 0, duration: 2, html: '<section style="color:var(--fg)">x</section>' }], palette });
  assert.match(html, /--accent: #ff7a1a;/);
  assert.match(html, /background: var\(--bg\)/);
  const { writeScene } = await import("../lib/team.mjs");
  let prompt = "";
  await writeScene({
    scene: { id: "s01", duration: 2, motion: "" },
    plan: { scenes: [{ id: "s01", texts: [], slots: [] }] },
    ask: async (role, p) => {
      prompt = p;
      return "<section>x</section>";
    },
    style: palette,
  });
  assert.match(prompt, /var\(--accent\) is the highlight \(#ff7a1a\)/);
});
