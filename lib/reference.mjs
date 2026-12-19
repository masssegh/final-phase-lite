// Takes a reference video apart so its look and timing can be copied: where the shots change, how long each part
// lasts, and a still from the start and the end of every part. The result is a blueprint.json that later steps (the
// agents that write the composition, and the questions to you about what to put in) read. The reference is never
// copied into the result, only looked at.
//
//   node lib/reference.mjs <reference video> <folder for the blueprint>
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { probe } from "./media.mjs";

const run = promisify(execFile);
const BIG = 64 * 1024 * 1024;

/** Where the picture changes sharply (a cut or a wipe), in seconds. */
export async function sceneCuts(file, { threshold = 0.25, ffmpeg = "ffmpeg" } = {}) {
  const { stderr } = await run(
    ffmpeg,
    ["-hide_banner", "-nostats", "-i", file, "-vf", `select='gt(scene\\,${threshold})',showinfo`, "-vsync", "vfr", "-f", "null", "-"],
    { maxBuffer: BIG },
  );
  return [...String(stderr).matchAll(/pts_time:(-?[\d.]+)/g)].map((m) => Number(m[1])).filter((t) => t > 0);
}

/**
 * Parts of the video, from the cuts. Long stretches with no cut (a text that animates in place, say) are split so no
 * part is longer than `maxLen` seconds, because those are where the motion happens.
 */
export function segmentsFrom(duration, cuts, { maxLen = 4 } = {}) {
  const points = [...new Set([0, ...cuts.filter((t) => t > 0 && t < duration), duration].map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const parts = Math.max(1, Math.ceil((end - start) / maxLen));
    for (let k = 0; k < parts; k++) {
      const a = start + ((end - start) * k) / parts;
      const b = start + ((end - start) * (k + 1)) / parts;
      out.push({ start: Math.round(a * 1000) / 1000, end: Math.round(b * 1000) / 1000 });
    }
  }
  return out.filter((s) => s.end - s.start > 0.05);
}

/** One still picture of the video at a moment, as a JPEG at a reasonable size. */
export async function frameAt(file, time, out, { ffmpeg = "ffmpeg", width = 540 } = {}) {
  await run(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-ss", Math.max(0, time).toFixed(3), "-i", file, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "4", out], { maxBuffer: BIG });
  return out;
}

/**
 * Looks at a reference video and writes `<outDir>/blueprint.json` with its parts and their stills. The texts, the
 * people and the objects in each part are left for the vision agent to fill in (`describe`).
 */
export async function analyzeReference({ file, outDir, options = {} }) {
  const info = await probe(file, options);
  if (!info.hasVideo) throw new Error("The reference has no picture to look at.");
  const cuts = await sceneCuts(file, options);
  const segments = segmentsFrom(info.duration, cuts, options);
  const framesDir = path.join(outDir, "frames");
  await mkdir(framesDir, { recursive: true });
  const scenes = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const inset = Math.min(0.25, (s.end - s.start) / 3);
    const first = await frameAt(file, s.start + inset, path.join(framesDir, `s${String(i).padStart(2, "0")}-start.jpg`), options);
    const last = await frameAt(file, s.end - inset, path.join(framesDir, `s${String(i).padStart(2, "0")}-end.jpg`), options);
    scenes.push({
      id: `s${String(i + 1).padStart(2, "0")}`,
      start: s.start,
      end: s.end,
      duration: Math.round((s.end - s.start) * 1000) / 1000,
      frames: [path.relative(outDir, first), path.relative(outDir, last)],
      // Filled in by the vision agent: what is on screen, how it moves, what to ask the user for.
      texts: [],
      elements: [],
      slots: [],
    });
  }
  const blueprint = {
    source: { file: path.basename(file), ...info },
    cuts: cuts.map((t) => Math.round(t * 1000) / 1000),
    scenes,
    createdAt: new Date().toISOString(),
  };
  await writeFile(path.join(outDir, "blueprint.json"), JSON.stringify(blueprint, null, 2) + "\n");
  return blueprint;
}

// ---- command line ----
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const [file, outDir] = process.argv.slice(2);
  if (!file || !outDir) {
    console.error("Usage: node lib/reference.mjs <reference video> <folder for the blueprint>");
    process.exit(1);
  }
  analyzeReference({ file: path.resolve(file), outDir: path.resolve(outDir) })
    .then((b) => console.log(`${b.scenes.length} parts in ${b.source.duration.toFixed(1)} s. Written to ${path.join(outDir, "blueprint.json")}`))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}

