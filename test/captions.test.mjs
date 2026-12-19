import { test } from "node:test";
import assert from "node:assert/strict";
import { captionsFor, captionTags, checkTranslation, translateLines } from "../lib/captions.mjs";

const speech = {
  language: "en",
  segments: [
    { start: 0.5, end: 2.5, text: "Focus is a skill." },
    { start: 2.6, end: 4.0, text: "<b>Practice</b> it daily." },
  ],
};

test("each speech segment becomes a timed caption, escaped, in the video's colours", () => {
  const tags = captionTags({ segments: speech.segments, palette: null });
  assert.equal(tags.length, 2);
  assert.match(tags[0], /id="caption-1" class="clip caption" data-start="0\.500" data-duration="2\.000"/);
  assert.match(tags[0], /Focus is a skill\./);
  assert.match(tags[1], /&lt;b&gt;Practice&lt;\/b&gt; it daily\./);
  assert.match(tags[0], /color:var\(--fg\)/);
});

test("captions come from a transcriber, with no model needed when not translating", async () => {
  const r = await captionsFor({ file: "/x.mp4", transcriber: async () => speech });
  assert.equal(r.segments.length, 2);
  assert.equal(r.note, null);
});

test("a silent recording has no captions, and says so", async () => {
  const r = await captionsFor({ file: "/x.mp4", transcriber: async () => ({ language: "en", segments: [] }) });
  assert.equal(r.segments.length, 0);
  assert.match(r.note, /No speech/);
});

test("the translation must give back one line per line", () => {
  assert.deepEqual(checkTranslation(["a", "b"], 2), []);
  assert.ok(checkTranslation(["a"], 2).length);
  assert.ok(checkTranslation("not a list", 2).length);
});

test("translated captions keep their timing, and a bad translation keeps the original lines", async () => {
  const answers = ["nope", '["التركيز مهارة.", "مارسها يومياً."]'];
  const ask = async () => answers.shift();
  const r = await captionsFor({ file: "/x.mp4", to: "ar", ask, transcriber: async () => speech });
  assert.equal(r.segments[0].text, "التركيز مهارة.");
  assert.equal(r.segments[0].start, 0.5);
  assert.equal(r.segments[1].end, 4.0);

  const bad = await captionsFor({ file: "/x.mp4", to: "ar", ask: async () => "[]", transcriber: async () => speech });
  assert.equal(bad.segments[0].text, "Focus is a skill.");
  assert.match(bad.note, /Not translated/);
});

test("the translator's answer is kept only when it is a valid list", async () => {
  const r = await translateLines({ lines: ["x"], to: "fr", ask: async () => '["y"]' });
  assert.deepEqual(r.lines, ["y"]);
});
