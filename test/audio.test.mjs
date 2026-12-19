import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SFX_NAMES, renderSounds, audioTags } from "../lib/audio.mjs";
import { checkFragment, assemble } from "../lib/team.mjs";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("the sound names a part may use are checked", () => {
  assert.deepEqual(checkFragment('<section data-sfx="whoosh">x</section>', []), []);
  assert.ok(checkFragment('<section data-sfx="boom">x</section>', []).some((e) => /does not exist/.test(e)));
});

test("a part's sound starts with the part, and a music bed runs under the whole video", () => {
  const tags = audioTags({
    parts: [
      { start: 0, duration: 3, html: '<section data-sfx="riser">a</section>' },
      { start: 3, duration: 3, html: "<section>b</section>" },
    ],
    duration: 6,
  });
  assert.equal(tags.length, 2);
  assert.match(tags[0], /src="audio\/riser\.wav" data-start="0\.000"/);
  assert.match(tags[1], /src="audio\/bed\.wav" data-start="0\.000" data-duration="6\.000"/);
  assert.equal(audioTags({ parts: [], duration: 6, bed: false }).length, 0);
});

test("the composition carries the sound elements inside its root", () => {
  const html = assemble({ title: "t", duration: 2, parts: [{ start: 0, duration: 2, html: "<section>x</section>" }], audio: ['<audio src="audio/bed.wav"></audio>'] });
  assert.match(html, /<audio src="audio\/bed\.wav"><\/audio>\n<\/div>/);
});

test("every sound effect is made by FFmpeg, with the music bed", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "audio-"));
  try {
    const files = await renderSounds({ outDir: dir, duration: 4 });
    for (const name of [...SFX_NAMES, "bed"]) {
      const d = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", files[name]]).toString());
      assert.ok(d > 0, `${name} has length`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
