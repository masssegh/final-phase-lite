import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { keepSegments, probe, findSilences } from "../lib/media.mjs";
import { importVideo, slugify, compositionHtml } from "../lib/import.mjs";
import { scanProject } from "../lib/project.mjs";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

// ---- pure logic ----

test("keeps the speech and leaves a breath of silence at each cut", () => {
  // 10 s video, silence from 3 to 5 s, padded by 0.12 s on each side.
  const keep = keepSegments(10, [{ start: 3, end: 5 }], { pad: 0.12, minKeep: 0.25 });
  assert.deepEqual(keep.map((s) => [+s.start.toFixed(2), +s.end.toFixed(2)]), [
    [0, 3.12],
    [4.88, 10],
  ]);
});

test("drops parts too short to keep, such as a click between two silences", () => {
  const keep = keepSegments(10, [{ start: 1, end: 4 }, { start: 4.2, end: 8 }], { pad: 0.1, minKeep: 0.5 });
  // The 0.2 s between the two silences is gone.
  assert.equal(keep.length, 2);
  assert.equal(keep[0].start, 0);
  assert.equal(keep[1].end, 10);
});

test("a video that is all speech keeps everything", () => {
  assert.deepEqual(keepSegments(5, []), [{ start: 0, end: 5 }]);
});

test("a trailing silence runs to the end and is cut", () => {
  const keep = keepSegments(6, [{ start: 4, end: 6 }], { pad: 0.1 });
  assert.deepEqual(keep, [{ start: 0, end: 4.1 }]);
});

test("folder names are safe and keep Arabic letters", () => {
  assert.equal(slugify("My  Clip!! v2"), "my-clip-v2");
  assert.equal(slugify("../../etc"), "etc");
  assert.equal(slugify("   "), "video");
  assert.equal(slugify("فيديو تجريبي"), "فيديو-تجريبي");
});

test("the composition escapes its title and names the right file", () => {
  const html = compositionHtml({ title: '<b>"x"</b>', src: "media/cut.mp4", width: 1280, height: 720, duration: 6.2409, fps: 25 });
  assert.match(html, /data-composition-id="main"/);
  assert.match(html, /data-no-timeline/);
  assert.match(html, /muted/);
  assert.match(html, /data-duration="6\.241"/);
  assert.match(html, /src="media\/cut\.mp4"/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /&lt;b&gt;&quot;x&quot;&lt;\/b&gt;/);
});

// ---- with FFmpeg ----

async function makeClip(dir) {
  // 8 s: a tone for 0-3 s, silence 3-5 s, a tone again 5-8 s, over a colour test picture.
  const out = path.join(dir, "talk.mp4");
  execFileSync(
    "ffmpeg",
    [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=duration=8:size=320x240:rate=25",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-filter_complex", "[2:a]atrim=duration=2[s];[1:a][s][3:a]concat=n=3:v=0:a=1[a]",
      "-map", "0:v", "-map", "[a]", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out,
    ],
    { stdio: "ignore" },
  );
  return out;
}

test("probe reads length, picture size and sound", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flp-"));
  try {
    const clip = await makeClip(dir);
    const info = await probe(clip);
    assert.ok(Math.abs(info.duration - 8) < 0.1, `duration ${info.duration}`);
    assert.equal(info.width, 320);
    assert.equal(info.height, 240);
    assert.equal(info.fps, 25);
    assert.equal(info.hasAudio, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("finds the silence in the middle", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flp-"));
  try {
    const silences = await findSilences(await makeClip(dir), { duration: 8 });
    assert.equal(silences.length, 1);
    assert.ok(Math.abs(silences[0].start - 3) < 0.15, `start ${silences[0].start}`);
    assert.ok(Math.abs(silences[0].end - 5) < 0.15, `end ${silences[0].end}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("importing with smart cut removes the silence and makes a window project", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flp-"));
  try {
    const clip = await makeClip(dir);
    const root = path.join(dir, "videos");
    await import("node:fs/promises").then((fs) => fs.mkdir(root));
    const r = await importVideo({ root, file: clip, name: "Talk", smartCut: true });

    assert.equal(r.folder, "talk");
    assert.equal(r.smartCut, true);
    // About 8 s minus the 2 s of silence (a breath of 0.12 s is kept on each side).
    assert.ok(Math.abs(r.duration - 6.24) < 0.3, `kept ${r.duration}`);
    const cut = await probe(path.join(root, "talk", "media", "cut.mp4"));
    assert.ok(Math.abs(cut.duration - r.duration) < 0.3, `file ${cut.duration}`);

    // The original is untouched and still there.
    const orig = await probe(path.join(root, "talk", "media", "original.mp4"));
    assert.ok(Math.abs(orig.duration - 8) < 0.1);

    // The window finds it as a HyperFrames composition.
    const { entries } = await scanProject(root);
    assert.deepEqual(entries, ["talk/index.html"]);
    const html = await readFile(path.join(root, "talk", "index.html"), "utf8");
    assert.match(html, /src="media\/cut\.mp4"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a video with nothing to cut is kept whole", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flp-"));
  try {
    const clip = await makeClip(dir);
    const root = path.join(dir, "videos");
    await import("node:fs/promises").then((fs) => fs.mkdir(root));
    const r = await importVideo({ root, file: clip, name: "Whole", smartCut: false });
    assert.equal(r.smartCut, false);
    assert.equal(r.playName, "original.mp4");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
