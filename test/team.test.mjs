import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJson, checkPlan, checkFragment, planVideo, writeScene, makeVideo, assemble } from "../lib/team.mjs";
import { segmentsFrom } from "../lib/reference.mjs";

// A reference of 3 parts, as lib/reference.mjs writes it (texts and elements filled in by a vision agent).
const blueprint = {
  source: { duration: 9, width: 720, height: 1280, fps: 30 },
  scenes: [
    { id: "s01", start: 0, end: 3, duration: 3, texts: ["Alex's big hook"], elements: ["a photo of a man", "grid"] },
    { id: "s02", start: 3, end: 6, duration: 3, texts: ["is not his hook"], elements: ["a hook drawing"] },
    { id: "s03", start: 6, end: 9, duration: 3, texts: [], elements: ["an eye drawing"] },
  ],
};

/** A fake model: answers in order from a script, so a bad first answer can be tested. */
function scripted(answers) {
  const calls = [];
  const ask = async (role, prompt) => {
    calls.push({ role, prompt });
    const next = answers.shift();
    if (next === undefined) throw new Error(`no answer left for ${role}`);
    return next;
  };
  return { ask, calls };
}

const goodPlan = JSON.stringify({
  scenes: [
    { id: "s01", texts: ["My big idea"], slots: [{ id: "photo-s01", kind: "image", question: "Which photo should go in the first part?" }] },
    { id: "s02", texts: ["is not my idea"], slots: [] },
    { id: "s03", texts: [], slots: [{ id: "title-s03", kind: "text", question: "What should the last line say?" }] },
  ],
});

test("parses JSON out of a fenced or wrapped answer", () => {
  assert.deepEqual(parseJson('Here you go:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('Sure! {"scenes":[]} thanks'), { scenes: [] });
  assert.throws(() => parseJson("no json here"), /no JSON/);
  assert.deepEqual(parseJson("ok: [1, 2]"), [1, 2]);
});

test("the plan must name every part once, with valid slots", () => {
  assert.deepEqual(checkPlan(JSON.parse(goodPlan), ["s01", "s02", "s03"]), []);
  const bad = { scenes: [{ id: "s01", texts: [], slots: [{ id: "Bad Slot!", kind: "video" }] }, { id: "s01", texts: [] }] };
  const errs = checkPlan(bad, ["s01", "s02", "s03"]);
  assert.ok(errs.some((e) => /kind/.test(e)));
  assert.ok(errs.some((e) => /lowercase/.test(e)));
  assert.ok(errs.some((e) => /listed twice/.test(e)));
  assert.ok(errs.some((e) => /"s02" is missing|Part "s02" is missing/.test(e)));
});

test("a fragment with a script, a handler or a web address is refused", () => {
  assert.deepEqual(checkFragment('<section><p data-slot="photo-1">x</p></section>', ["photo-1"]), []);
  assert.ok(checkFragment("<section><script>alert(1)</script></section>", []).length);
  assert.ok(checkFragment('<section><p onclick="x()">x</p></section>', []).length);
  assert.ok(checkFragment('<section><img src="https://example.com/a.jpg"></section>', []).length);
  assert.ok(checkFragment('<section><p data-slot="photo-9">x</p></section>', ["photo-1"]).length);
});

test("the planner retries with the reason when its first answer is wrong", async () => {
  const { ask, calls } = scripted(["not json at all", goodPlan]);
  const r = await planVideo({ blueprint, idea: "a tool for focus", ask });
  assert.ok(r.plan, r.error);
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /no JSON in it/);
  assert.deepEqual(
    r.questions.map((q) => q.id),
    ["photo-s01", "title-s03"],
  );
});

test("a planner that never gets it right says so, instead of guessing", async () => {
  const { ask } = scripted(["x", "x", "x"]);
  const r = await planVideo({ blueprint, idea: "idea", ask });
  assert.equal(r.plan, undefined);
  assert.match(r.error, /planner/);
});

test("a part is written with only its planned slots", async () => {
  const plan = JSON.parse(goodPlan);
  const { ask } = scripted([
    '<section><p data-slot="wrong">x</p></section>',
    '<section><img data-slot="photo-s01" alt="your photo"><h1>My big idea</h1></section>',
  ]);
  const w = await writeScene({ scene: blueprint.scenes[0], plan, ask });
  assert.match(w.html, /data-slot="photo-s01"/);
});

test("the whole video: every part is timed and the questions come out", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "team-"));
  try {
    const answers = [
      goodPlan,
      '<section><h1>My big idea</h1><img data-slot="photo-s01" alt=""></section>',
      "<section><p>is not my idea</p></section>",
      '<section><h2 data-slot="title-s03"></h2></section>',
    ];
    const { ask } = scripted(answers);
    const r = await makeVideo({ blueprint, idea: "focus", ask, outDir: dir, title: "Focus <demo>" });
    assert.equal(r.ok, true, r.error);
    const html = await readFile(r.file, "utf8");
    assert.equal((html.match(/class="clip part"/g) ?? []).length, 3);
    assert.match(html, /data-start="6\.000" data-duration="3\.000"/);
    assert.match(html, /data-duration="9\.000"/);
    assert.doesNotMatch(html, /<demo>/);
    assert.equal(r.questions.length, 2);
    const slots = JSON.parse(await readFile(path.join(dir, "slots.json"), "utf8"));
    assert.equal(slots.questions[0].question, "Which photo should go in the first part?");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed HyperFrames check is reported, and the file is kept for the window", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "team-"));
  try {
    const answers = [goodPlan, "<section>a</section>", "<section>b</section>", "<section>c</section>"];
    const { ask } = scripted(answers);
    const lint = async () => ["✗ video_missing_muted [clip]"];
    const r = await makeVideo({ blueprint, idea: "focus", ask, outDir: dir, lint });
    assert.equal(r.ok, false);
    assert.equal(r.stage, "check");
    assert.match(r.error, /video_missing_muted/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the reference's parts become a timeline that covers its whole length", () => {
  const segs = segmentsFrom(28, [4.9, 6.13, 8.87, 11.7], { maxLen: 4 });
  assert.equal(segs[0].start, 0);
  assert.equal(segs[segs.length - 1].end, 28);
  for (const s of segs) assert.ok(s.end - s.start <= 4 + 1e-9);
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].start, segs[i - 1].end);
});

test("assembled HTML has no scripts of its own beyond the timeline registration", () => {
  const html = assemble({ title: "t", duration: 3, parts: [{ start: 0, duration: 3, html: "<section>x</section>" }] });
  assert.equal((html.match(/<script/g) ?? []).length, 1);
});
