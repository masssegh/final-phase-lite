import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PRESETS, isPreset, prepareMotion, tweenCode, motionScript } from "../lib/motion.mjs";
import { checkFragment, makeVideo } from "../lib/team.mjs";

test("every preset has a start, an end and a duration", () => {
  for (const [name, p] of Object.entries(PRESETS)) {
    assert.ok(p.from && p.to && p.duration > 0, name);
  }
  assert.equal(isPreset("slideUp"), true);
  assert.equal(isPreset("constructor"), false);
  assert.equal(isPreset("spin"), false);
});

test("the motions of a part get ids and start at its time in the video", () => {
  const html = '<section><h1 data-anim="slideUp">Hook</h1><p data-anim="fadeIn" data-anim-at="0.5">Line</p><b data-anim="nope">x</b></section>';
  const r = prepareMotion({ html, start: 10, duration: 3, counter: 0 });
  assert.equal(r.tweens.length, 2);
  assert.deepEqual(r.tweens.map((t) => t.id), ["a1", "a2"]);
  assert.equal(r.tweens[0].at, 10);
  assert.equal(r.tweens[1].at, 10.5);
  assert.match(r.html, /<h1 data-anim-id="a1" data-anim="slideUp">/);
  assert.doesNotMatch(r.html, /data-anim-id="a3"/);
  // An unknown preset is left as it is (the writer's check refuses it before this).
  assert.match(r.html, /<b data-anim="nope">/);
});

test("the ids keep counting across parts, so they are unique", () => {
  const a = prepareMotion({ html: '<i data-anim="popIn">a</i>', start: 0, duration: 2, counter: 0 });
  const b = prepareMotion({ html: '<i data-anim="popIn">b</i>', start: 2, duration: 2, counter: a.counter });
  assert.deepEqual([...a.tweens, ...b.tweens].map((t) => t.id), ["a1", "a2"]);
});

test("a motion never runs past its part", () => {
  const r = prepareMotion({ html: '<i data-anim="wipe" data-anim-at="9">x</i>', start: 0, duration: 1, counter: 0 });
  assert.ok(r.tweens[0].at <= 0.9 + 1e-9);
  assert.ok(r.tweens[0].at + r.tweens[0].duration <= 1 + 1e-9);
});

test("a tween targets the element by its id, and a stagger targets its children", () => {
  const code = tweenCode({ id: "a4", preset: "stagger", at: 2, duration: 0.45 });
  assert.match(code, /tl\.fromTo\("\[data-anim-id=\\"a4\\"\] > \*"/);
  assert.match(code, /"stagger":0\.12/);
  assert.match(code, /, 2\);$/);
});

test("the script registers one timeline for the whole video", () => {
  const s = motionScript({ tweens: [{ id: "a1", preset: "fadeIn", at: 1, duration: 0.5 }], duration: 28 });
  assert.match(s, /gsap\.timeline\(\{ paused: true \}\)/);
  assert.match(s, /tl\.to\(\{\}, \{ duration: 28 \}, 0\)/);
  assert.match(s, /window\.__timelines\["main"\] = tl;/);
});

test("the writer's check refuses unknown motions and motions it did not get", () => {
  assert.deepEqual(checkFragment('<section><h1 data-anim="slideUp">x</h1></section>', []), []);
  assert.ok(checkFragment('<section><h1 data-anim="spin">x</h1></section>', []).some((e) => /does not exist/.test(e)));
  assert.ok(checkFragment('<section><h1 data-anim-id="a9">x</h1></section>', []).length);
});

test("a video with motions carries GSAP with it and plays the motions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "motion-"));
  try {
    const blueprint = {
      source: { duration: 4 },
      scenes: [
        { id: "s01", start: 0, end: 2, duration: 2, texts: ["Hook"], elements: [], motion: "slides" },
        { id: "s02", start: 2, end: 4, duration: 2, texts: [], elements: [], motion: "" },
      ],
    };
    const plan = JSON.stringify({ scenes: [{ id: "s01", texts: ["My idea"], slots: [] }, { id: "s02", texts: [], slots: [] }] });
    const answers = [plan, '<section><h1 data-anim="slideUp">My idea</h1></section>', '<section><p data-anim="stagger">a</p></section>'];
    const ask = async () => answers.shift();
    const r = await makeVideo({ blueprint, idea: "focus", ask, outDir: dir, title: "Motion" });
    assert.equal(r.ok, true, r.error);
    const html = await readFile(r.file, "utf8");
    assert.match(html, /<script src="vendor\/gsap\.min\.js"><\/script>/);
    assert.match(html, /data-anim-id="a1"/);
    assert.match(html, /data-anim-id="a2"/);
    assert.match(html, /window\.__timelines\["main"\] = tl;/);
    assert.ok(existsSync(path.join(dir, "vendor", "gsap.min.js")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
