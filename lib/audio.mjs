// Sound for the new video, made by FFmpeg itself: a few sound effects (a whoosh, a click, a riser, a hit) and a quiet
// music bed. Nothing is downloaded and nothing is copied, so there is no licence to check. A part asks for a sound
// with data-sfx="whoosh"; the sound starts when the part starts.
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What each sound is made of, as FFmpeg filters (lavfi sources, then shaped). */
export const SFX = {
  whoosh: { args: ["-f", "lavfi", "-i", "anoisesrc=d=0.7:c=pink"], filter: "highpass=f=400,lowpass=f=5000,afade=t=in:d=0.3,afade=t=out:st=0.35:d=0.35,volume=0.8" },
  click: { args: ["-f", "lavfi", "-i", "sine=frequency=1800:duration=0.08"], filter: "afade=t=out:st=0.01:d=0.07,volume=0.7" },
  riser: { args: ["-f", "lavfi", "-i", "anoisesrc=d=1.2:c=white"], filter: "highpass=f=900,afade=t=in:d=1.2,volume=0.35" },
  hit: { args: ["-f", "lavfi", "-i", "sine=frequency=55:duration=0.6"], filter: "afade=t=out:st=0.05:d=0.55,volume=1.4" },
};
export const SFX_NAMES = Object.keys(SFX);

/** A quiet music bed: three low tones that slowly fade in and out, as long as the video. */
export function bedArgs(duration) {
  return {
    args: [
      "-f", "lavfi", "-i", `sine=frequency=110:duration=${duration}`,
      "-f", "lavfi", "-i", `sine=frequency=165:duration=${duration}`,
      "-f", "lavfi", "-i", `sine=frequency=220:duration=${duration}`,
    ],
    filter: `[0:a][1:a][2:a]amix=inputs=3:normalize=0,afade=t=in:d=2,afade=t=out:st=${Math.max(0, duration - 2).toFixed(2)}:d=2,volume=0.12`,
  };
}

/** Makes the sound files in `<outDir>/audio`. Returns their paths, by name. */
export async function renderSounds({ outDir, duration, ffmpeg = "ffmpeg" }) {
  const dir = path.join(outDir, "audio");
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const name of SFX_NAMES) {
    const file = path.join(dir, `${name}.wav`);
    const r = SFX[name];
    await run(ffmpeg, ["-y", "-v", "error", ...r.args, "-filter:a", r.filter, "-ac", "2", file]);
    out[name] = file;
  }
  const bed = bedArgs(duration);
  const bedFile = path.join(dir, "bed.wav");
  await run(ffmpeg, ["-y", "-v", "error", ...bed.args, "-filter_complex", bed.filter, "-ac", "2", bedFile]);
  out.bed = bedFile;
  return out;
}

/** The audio elements of the composition: one per sound a part asks for, and the music bed for the whole video. */
export function audioTags({ parts, duration, bed = true }) {
  const tags = [];
  // Every audio element needs an id: the renderer finds media by it, and without one the sound is silent.
  let n = 0;
  for (const p of parts) {
    for (const m of (p.html ?? "").matchAll(/data-sfx="([a-z]+)"/g)) {
      if (!SFX_NAMES.includes(m[1])) continue;
      n += 1;
      tags.push(`<audio id="sfx-${n}" class="clip" src="audio/${m[1]}.wav" data-start="${p.start.toFixed(3)}" data-duration="${Math.min(1.5, p.duration).toFixed(3)}" data-volume="0.8" data-has-audio="true"></audio>`);
    }
  }
  if (bed) tags.push(`<audio id="bed" class="clip" src="audio/bed.wav" data-start="0.000" data-duration="${duration.toFixed(3)}" data-volume="0.6" data-has-audio="true"></audio>`);
  return tags;
}

/**
 * The composition's caption elements: one timed line per speech segment, placed at the bottom of the frame in the
 * video's colours. A segment is shown from its start to its end.
 */
export function captionTags({ segments, palette }) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return segments.map((s, i) => {
    const d = Math.max(0.2, s.end - s.start);
    return `<div id="caption-${i + 1}" class="clip caption" data-start="${s.start.toFixed(3)}" data-duration="${d.toFixed(3)}" style="position:absolute;left:6%;right:6%;bottom:9%;text-align:center;font:600 56px/1.2 system-ui,sans-serif;color:var(--fg);text-shadow:0 2px 12px rgba(0,0,0,.6)"><span style="background:rgba(0,0,0,.45);padding:6px 16px;border-radius:12px">${esc(s.text)}</span></div>`;
  });
}

