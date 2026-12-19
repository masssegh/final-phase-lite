import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { makeFromReference } from "../lib/make.mjs";
import { applySlots } from "../lib/team.mjs";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

// A short reference with a cut in the middle: a colour picture that changes at 2 s, with a tone throughout.
async function makeReference(dir) {
  const out = path.join(dir, "reference.mp4");
  execFileSync(
    "ffmpeg",
    [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=red:size=320x568:rate=25:duration=2",
      "-f", "lavfi", "-i", "color=c=blue:size=320x568:rate=25:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=330:duration=4",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
      "-map", "[v]", "-map", "2:a", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out,
    ],
    { stdio: "ignore" },
  );
  return out;
}

/** A model stub that answers each role by what the prompt asks for. It sees only the prompts, like a real model. */
function stubModel() {
  const roles = [];
  const ask = async (role, prompt) => {
    roles.push(role);
    if (role === "reader") return JSON.stringify({ texts: ["Hook"], elements: ["a photo of a person"], motion: "slides in" });
    if (role === "planner") {
      const ids = [...prompt.matchAll(/^(s\d+):/gm)].map((m) => m[1]);
      return JSON.stringify({
        scenes: ids.map((id, i) => ({
          id,
          texts: ["My idea"],
          slots: i === 0 ? [{ id: "photo-s01", kind: "image", question: "Which photo goes in the first part?" }] : [],
        })),
      });
    }
    // The writer: the first part gets the picture slot, the others get a title.
    if (prompt.includes("photo-s01")) return '<section><img data-slot="photo-s01" alt=""><h1>My idea</h1></section>';
    return "<section><h1>My idea</h1></section>";
  };
  return { ask, roles };
}

test("a reference and an idea make a new project, with the questions for the user", { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "make-"));
  try {
    const reference = await makeReference(dir);
    const outDir = path.join(dir, "my-video");
    await import("node:fs/promises").then((fs) => fs.mkdir(outDir));
    const { ask, roles } = stubModel();
    const r = await makeFromReference({ reference, outDir, idea: "a tool for focus", name: "Focus", ask });

    assert.equal(r.ok, true, r.error);
    assert.ok(r.scenes >= 2, `parts ${r.scenes}`);
    assert.deepEqual([...new Set(roles)].sort(), ["planner", "reader", "writer"]);
    assert.equal(r.readerFailed.length, 0);
    assert.equal(r.questions.length, 1);
    assert.equal(r.questions[0].id, "photo-s01");

    const html = await readFile(path.join(outDir, "index.html"), "utf8");
    assert.equal((html.match(/class="clip part"/g) ?? []).length, r.scenes);
    assert.match(html, /<title>Focus<\/title>/);

    // The user answers: a photo and nothing else. Their picture goes in, and the project is ready for the window.
    const photo = path.join(dir, "me.png");
    await writeFile(photo, "png bytes");
    await applySlots({ dir: outDir, answers: { "photo-s01": { kind: "image", file: photo } } });
    const filled = await readFile(path.join(outDir, "index.html"), "utf8");
    assert.match(filled, /src="media\/slot-photo-s01\.png"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
