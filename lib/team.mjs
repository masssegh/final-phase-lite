// A team of small agents that makes a new video in the style of a reference blueprint, from your own idea.
//
// Why a team: a free model is weak at a big job ("re-edit this whole video") and good at a small one ("write the text
// for part 3 as JSON with these three fields"). So the big job is cut into small ones, each with one role, a narrow
// output format, and a check done by code (not by the model). When a check fails, the same role tries again with the
// reason in its prompt, a few times, and then the team says what it could not do instead of guessing.
//
// The model is passed in as `ask(role, prompt) -> text`, so the team works with OpenCode, Claude Code, or a test stub.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRESET_NAMES, isPreset, prepareMotion, motionScript } from "./motion.mjs";
import { DEFAULT_PALETTE } from "./style.mjs";
import { SFX_NAMES, renderSounds, audioTags, captionTags } from "./audio.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ROLES = {
  planner: {
    needs: "text",
    task: "Decide what each part of the new video says, and which parts the user should supply (a photo, a line of text).",
  },
  writer: {
    needs: "text",
    task: "Write the HTML for one part of the video: the text and shapes, placed on a 1080x1920 frame, with no scripts and no links.",
  },
  checker: {
    needs: "code",
    task: "Checks made by code, not by a model: the JSON shape, the HTML rules, and the HyperFrames lint.",
  },
};

const MAX_TRIES = 3;

/** Pulls the first JSON object out of a model's answer (models often wrap it in prose or a code fence). */
export function parseJson(text) {
  const s = String(text ?? "");
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : s;
  // A JSON object or a JSON list, whichever the answer starts with.
  const starts = [candidate.indexOf("{"), candidate.indexOf("[")].filter((i) => i >= 0);
  if (!starts.length) throw new Error("The answer has no JSON in it.");
  const start = Math.min(...starts);
  const close = candidate[start] === "[" ? "]" : "}";
  const end = candidate.lastIndexOf(close);
  if (end < start) throw new Error("The answer has no JSON in it.");
  return JSON.parse(candidate.slice(start, end + 1));
}

/** The planner's answer must name every part, give its text, and list what the user should supply. */
export function checkPlan(plan, sceneIds) {
  const errors = [];
  if (!plan || !Array.isArray(plan.scenes)) return ["The answer needs a \"scenes\" list."];
  const seen = new Set();
  for (const s of plan.scenes) {
    if (!s || typeof s.id !== "string") {
      errors.push("Every part needs an \"id\".");
      continue;
    }
    if (!sceneIds.includes(s.id)) errors.push(`"${s.id}" is not a part of the reference.`);
    if (seen.has(s.id)) errors.push(`"${s.id}" is listed twice.`);
    seen.add(s.id);
    if (!Array.isArray(s.texts) || s.texts.some((t) => typeof t !== "string" || t.length > 120)) errors.push(`"${s.id}": "texts" must be short strings.`);
    for (const slot of s.slots ?? []) {
      if (!["image", "text"].includes(slot?.kind)) errors.push(`"${s.id}": a slot's kind must be "image" or "text".`);
      if (!slot?.id || !/^[a-z0-9-]+$/.test(slot.id)) errors.push(`"${s.id}": a slot needs an id of lowercase letters, digits and dashes.`);
    }
  }
  for (const id of sceneIds) if (!seen.has(id)) errors.push(`Part "${id}" is missing.`);
  return errors;
}

/** The HTML a part may contain: no scripts, no frames, no handlers, no links out, and only the slots it was given. */
export function checkFragment(html, allowedSlots) {
  const errors = [];
  if (/<\s*(script|iframe|object|embed|link|style\s+src)/i.test(html)) errors.push("No scripts, frames or links are allowed.");
  if (/\son[a-z]+\s*=/i.test(html)) errors.push("No event handlers (onclick and the like) are allowed.");
  if (/(https?:)?\/\/[^\s"'<>)]+/i.test(html)) errors.push("No web addresses: use the slots for pictures.");
  for (const m of html.matchAll(/data-slot\s*=\s*["']([^"']+)["']/g)) {
    if (!allowedSlots.includes(m[1])) errors.push(`The slot "${m[1]}" was not planned.`);
  }
  for (const m of html.matchAll(/data-anim\s*=\s*["']([^"']*)["']/g)) {
    if (!isPreset(m[1])) errors.push(`The motion "${m[1]}" does not exist. Use one of: ${PRESET_NAMES.join(", ")}.`);
  }
  if (/data-anim-id/.test(html)) errors.push("data-anim-id is set by the system, not by you.");
  for (const m of html.matchAll(/data-sfx\s*=\s*["']([^"']*)["']/g)) {
    if (!SFX_NAMES.includes(m[1])) errors.push(`The sound "${m[1]}" does not exist. Use one of: ${SFX_NAMES.join(", ")}.`);
  }
  if (!html.trim()) errors.push("The part is empty.");
  return errors;
}

/** Runs `fn(feedback)` until its errors list is empty or the tries run out. */
export async function withRetries(name, fn, check) {
  let feedback = "";
  let last = [];
  for (let i = 0; i < MAX_TRIES; i++) {
    let out;
    try {
      out = await fn(feedback);
    } catch (e) {
      // The model failed to answer at all (no network, a crash): a failed try, with the reason.
      last = [e.message];
      feedback = `The last try failed: ${e.message}. Try again.`;
      continue;
    }
    // An empty answer is no answer at all, whatever the check would say about it.
    const empty = out == null || (typeof out === "string" && !out.trim());
    last = empty ? ["The answer was empty."] : check(out);
    if (!last.length) return { ok: true, value: out, tries: i + 1 };
    feedback = `Your last answer had these problems, fix them all:\n- ${last.join("\n- ")}`;
  }
  return { ok: false, error: `${name}: ${last.join("; ")}`, tries: MAX_TRIES };
}

/**
 * Plans the video: which text each part says, and what to ask the user for. `idea` is the user's own idea.
 * Returns { plan, questions } or { error }.
 */
export async function planVideo({ blueprint, idea, ask }) {
  const ids = blueprint.scenes.map((s) => s.id);
  const facts = blueprint.scenes
    .map((s) => `${s.id}: ${s.start.toFixed(2)}-${s.end.toFixed(2)} s${s.texts?.length ? `, shows ${s.texts.map((t) => `"${t}"`).join(", ")}` : ""}${s.elements?.length ? `, has ${s.elements.join(", ")}` : ""}`)
    .join("\n");
  const r = await withRetries(
    "planner",
    (feedback) =>
      ask("planner", [
        ROLES.planner.task,
        `The user's idea: ${idea}`,
        `The parts of the reference (keep the same ids):\n${facts}`,
        `Answer with JSON only: {"scenes":[{"id":"s01","texts":["..."],"slots":[{"id":"photo-s01","kind":"image","question":"What photo should go here?"}]}]}. Use "image" for a picture the user supplies, "text" for words the user supplies. Never copy the reference's people, names or logos.`,
        feedback,
      ].filter(Boolean).join("\n\n")).then(parseJson).catch((e) => ({ __error: e.message })),
    (plan) => (plan.__error ? [plan.__error] : checkPlan(plan, ids)),
  );
  if (!r.ok) return { error: r.error };
  const questions = r.value.scenes.flatMap((s) => (s.slots ?? []).map((slot) => ({ scene: s.id, id: slot.id, kind: slot.kind, question: slot.question ?? `What ${slot.kind === "image" ? "picture" : "text"} goes here?` })));
  return { plan: r.value, questions };
}

/**
 * Writes the HTML of one part. Its slots are the ones the plan listed for it. Returns { html } or { error }.
 */
/**
 * How well a part fits its plan: its words are there, its motions are used, its slots are placed. Used to choose
 * between candidates; it never decides whether a part is valid (that is checkFragment).
 */
export function scoreFragment(html, planned = {}) {
  const words = (x) => String(x).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const text = new Set(words(html.replace(/<[^>]+>/g, " ")));
  let score = 0;
  for (const t of planned.texts ?? []) {
    const want = words(t);
    if (want.length) score += 3 * (want.filter((w) => text.has(w)).length / want.length);
  }
  const motions = [...html.matchAll(/data-anim="([a-zA-Z]+)"/g)].filter((m) => isPreset(m[1])).length;
  score += Math.min(motions, 3) * 2;
  for (const s of planned.slots ?? []) if (html.includes(`data-slot="${s.id}"`)) score += 2;
  if (/var\(--(bg|fg|accent)\)/.test(html)) score += 2;
  if (html.length > 4000) score -= 5;
  return Math.round(score * 100) / 100;
}

function writerPrompt({ scene, planned, feedback, style }) {
  return [
    ROLES.writer.task,
    `Sound: to play a sound when the part starts, add data-sfx="<name>" to the part's root element, where the name is one of: ${SFX_NAMES.join(", ")}. Use at most one.`,
    `Colours: use only these CSS variables for colour. var(--bg) is the background (${style.background}), var(--fg) is the text (${style.foreground}), var(--accent) is the highlight (${style.accent}). Never write a colour value yourself.`,
    `This part runs ${scene.duration.toFixed(2)} seconds. Its words: ${JSON.stringify(planned.texts ?? [])}. Its slots (the user's pictures or words): ${JSON.stringify(planned.slots ?? [])}.`,
    `Use data-slot="<slot id>" on each slot's element, and nothing else. Answer with the HTML of the part only, inside one <section>.`,
    `Motion: to animate an element when the part starts, add data-anim="<name>", where the name is one of: ${PRESET_NAMES.join(", ")}. Add data-anim-at="<seconds after the part starts>" to delay it. The reference moves like this: ${JSON.stringify(scene.motion ?? "")}. Use only the names listed; never write your own animation code.`,
    feedback,
  ].filter(Boolean).join("\n\n");
}

/**
 * Writes the HTML of one part. With `candidates` above 1, that many tries run side by side (they can use different
 * models, when `ask` picks one per call), each checked, and the one that fits its plan best is kept.
 * Returns { html, score, valid, candidates } or { error }.
 */
export async function writeScene({ scene, plan, ask, candidates = 1, writerModels = [], style = DEFAULT_PALETTE }) {
  const planned = plan.scenes.find((s) => s.id === scene.id) ?? { texts: [], slots: [] };
  const allowed = (planned.slots ?? []).map((s) => s.id);
  const n = Math.max(1, Math.floor(candidates));
  const tries = await Promise.all(
    Array.from({ length: n }, (_, i) => {
      // Competing models: try i uses writerModels[i], so each model gets its own try at the part.
      const model = writerModels.length ? writerModels[i % writerModels.length] : undefined;
      return withRetries(`writer ${scene.id}`, (feedback) => ask("writer", writerPrompt({ scene, planned, feedback, style }), { model }), (html) => checkFragment(String(html), allowed)).then((r) => ({ ...r, model }));
    }),
  );
  const good = tries
    .filter((r) => r.ok)
    .map((r) => ({ html: String(r.value).trim(), score: scoreFragment(String(r.value), planned), model: r.model }))
    .sort((a, b) => b.score - a.score);
  if (!good.length) return { error: tries[0].error };
  return { html: good[0].html, score: good[0].score, valid: good.length, candidates: n, model: good[0].model ?? null };
}

/** The composition: every part as a timed section of one 1080x1920 frame. */
export function assemble({ title, duration, parts, width = 1080, height = 1920, fps = 30, motion = null, palette = DEFAULT_PALETTE, audio = [] }) {
  // Each part is a clip with an id and the "clip" class, so the HyperFrames Studio can select and edit it.
  // The writer's outer <section> becomes the part itself, so the Studio sees one clip per part with no nesting.
  const inner = (h) => h.trim().replace(/^<section\b([^>]*)>([\s\S]*)<\/section>$/i, (_, attrs, body) => (/^\s*$/.test(attrs) ? body : `<div${attrs}>${body}</div>`)).trim();
  const sections = parts
    .map((p, i) => `<div id="part-${i + 1}" class="clip part" data-start="${p.start.toFixed(3)}" data-duration="${p.duration.toFixed(3)}">\n${inner(p.html)}\n</div>`)
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title.replace(/[<&]/g, "")}</title>
${motion ? '<script src="vendor/gsap.min.js"></script>' : ""}
<style>
  :root { --bg: ${palette.background}; --fg: ${palette.foreground}; --accent: ${palette.accent}; }
  html, body { margin: 0; background: var(--bg); }
  #root { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: var(--bg); }
  .part { position: absolute; inset: 0; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-no-timeline data-start="0" data-duration="${duration.toFixed(3)}" data-width="${width}" data-height="${height}" data-fps="${fps}">
${sections}
${audio.join("\n")}
</div>
${motion ? motion.script : `<script>
  window.__timelines = window.__timelines || {};
</script>`}
</body>
</html>
`;
}

/**
 * The whole job: plan, write every part, assemble, and check. `slotValues` fills what the user supplied
 * (a text, or a path to a picture) into the slots; the rest stay as visible placeholders.
 */
export async function makeVideo({ blueprint, idea, ask, outDir, lint = null, title = "New video", candidates = 1, writerModels = [], captions = [], onProgress = () => {} }) {
  const style = blueprint.style ?? DEFAULT_PALETTE;
  onProgress("Planning the parts and the questions for you");
  const planned = await planVideo({ blueprint, idea, ask });
  if (planned.error) return { ok: false, stage: "plan", error: planned.error };
  const parts = [];
  const failed = [];
  const scores = [];
  for (const [i, scene] of blueprint.scenes.entries()) {
    onProgress(`Writing part ${i + 1} of ${blueprint.scenes.length} (${candidates} ${candidates > 1 ? "tries" : "try"})`);
    const w = await writeScene({ scene, plan: planned.plan, ask, candidates, writerModels, style });
    if (w.score != null) scores.push({ id: scene.id, score: w.score, valid: w.valid, model: w.model ?? null });
    if (w.error) {
      failed.push(w.error);
      continue;
    }
    parts.push({ start: scene.start, duration: scene.duration, html: w.html });
  }
  if (failed.length) return { ok: false, stage: "write", error: failed.join("\n"), questions: planned.questions };
  onProgress("Checking the composition");
  // The motions: each data-anim element gets an id and a tween, all on one timeline for the whole video.
  const duration = blueprint.source.duration;
  let counter = 0;
  const tweens = [];
  const withMotion = parts.map((p) => {
    const r = prepareMotion({ html: p.html, start: p.start, duration: p.duration, counter });
    counter = r.counter;
    tweens.push(...r.tweens);
    return { ...p, html: r.html };
  });
  const motion = tweens.length ? { script: motionScript({ tweens, duration }) } : null;
  if (motion) {
    await mkdir(path.join(outDir, "vendor"), { recursive: true });
    await copyFile(path.join(HERE, "..", "vendor", "gsap", "gsap.min.js"), path.join(outDir, "vendor", "gsap.min.js"));
  }
  // Sound: the effects the parts asked for, and a quiet bed under the whole video. Needs FFmpeg; without it the video
  // is made silent, and the answer says so.
  let audio = [];
  let soundNote = null;
  try {
    await renderSounds({ outDir, duration });
    audio = audioTags({ parts: withMotion, duration });
  } catch (e) {
    soundNote = `No sound: ${e.code === "ENOENT" ? "FFmpeg isn't installed" : e.message.split("\n")[0]}`;
  }
  // Captions (from a recording, see lib/captions.mjs) sit on top of the picture, in the video's colours.
  const allAudio = [...audio, ...captionTags({ segments: captions, palette: style })];
  const html = assemble({ title, duration, parts: withMotion, width: 1080, height: 1920, fps: 30, motion, palette: style, audio: allAudio });
  const file = path.join(outDir, "index.html");
  await writeFile(file, html);
  await writeFile(path.join(outDir, "slots.json"), JSON.stringify({ questions: planned.questions }, null, 2) + "\n");
  if (lint) {
    const problems = await lint(file);
    if (problems.length) return { ok: false, stage: "check", error: problems.join("\n"), file, questions: planned.questions };
  }
  return { ok: true, file, questions: planned.questions, scores, soundNote };
}

const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Puts what the user supplied into the slots of a composition. A text slot gets the words; an image slot gets the
 * picture's path (`src`, relative to the composition). A slot the user left out stays as its placeholder.
 */
export function fillSlots(html, values) {
  let out = html;
  for (const [id, v] of Object.entries(values ?? {})) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const tagRe = new RegExp(`<([a-z0-9]+)\\b[^>]*data-slot=["']${id}["'][^>]*>`, "i");
    const m = out.match(tagRe);
    if (!m) continue;
    const tag = m[0];
    const name = m[1].toLowerCase();
    if (v.kind === "text") {
      const closeRe = new RegExp(`(${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})[\\s\\S]*?(</${name}>)`, "i");
      out = out.replace(closeRe, (_, open, close) => open + escText(v.text) + close);
    } else if (v.kind === "image" && typeof v.src === "string") {
      const src = escText(v.src);
      let next;
      if (name === "img") {
        next = tag.replace(/\ssrc=("[^"]*"|'[^']*')/i, "").replace(/>$/, ` src="${src}">`);
      } else {
        const style = `background-image:url('${src}');background-size:cover;background-position:center;`;
        next = /\sstyle=["']/i.test(tag)
          ? tag.replace(/\sstyle=(["'])/i, (_, q) => ` style=${q}${style}`)
          : tag.replace(/>$/, ` style="${style}">`);
      }
      out = out.replace(tag, next);
    }
  }
  return out;
}

/**
 * Applies the user's answers to a made project: copies each picture into its media folder, fills the slots, and
 * writes index.html again. `answers` is { slotId: { kind: "text", text } | { kind: "image", file } }.
 */
export async function applySlots({ dir, answers }) {
  const file = path.join(dir, "index.html");
  const { mkdir } = await import("node:fs/promises");
  const values = {};
  await mkdir(path.join(dir, "media"), { recursive: true });
  for (const [id, a] of Object.entries(answers ?? {})) {
    if (a.kind === "text") values[id] = { kind: "text", text: String(a.text ?? "").slice(0, 300) };
    else if (a.kind === "image") {
      const ext = (path.extname(a.file ?? "").toLowerCase().match(/^\.(jpe?g|png|webp|gif)$/) ?? [".png"])[0];
      const dest = `slot-${id}${ext}`;
      await copyFile(a.file, path.join(dir, "media", dest));
      values[id] = { kind: "image", src: `media/${dest}` };
    }
  }
  const before = await readFile(file, "utf8");
  const html = fillSlots(before, values);
  await writeFile(file, html);
  // Only the slots the video really has: an answer for a slot that isn't there changes nothing, and is not reported.
  const filled = Object.keys(values).filter((id) => new RegExp(`data-slot=["']${id}["']`).test(before));
  return { filled };
}

/**
 * The composition's checks by HyperFrames itself (its own linter, the version this project pins). Returns the lines
 * that are errors. Needs npm and the network the first time.
 */
export async function hyperframesLint(file, { version = "0.9.56", exec } = {}) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = exec ?? promisify(execFile);
  const dir = path.dirname(file);
  const out = await run("npx", ["--yes", `hyperframes@${version}`, "lint", path.basename(file)], { cwd: dir, maxBuffer: 16 * 1024 * 1024, timeout: 300000 })
    .then((r) => String(r.stdout ?? "") + String(r.stderr ?? ""))
    .catch((e) => String(e.stdout ?? "") + String(e.stderr ?? "") + String(e.message ?? ""));
  return out.split("\n").filter((l) => l.includes("✗")).map((l) => l.trim());
}
