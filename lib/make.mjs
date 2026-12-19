// The whole path from a reference video and your idea to a new project:
//   1. take the reference apart (lib/reference.mjs),
//   2. read what is on screen in each part (lib/reader.mjs, a model that sees pictures),
//   3. plan and write the new video from your idea (lib/team.mjs),
//   4. check it with HyperFrames, and list the questions for you (what photo, what words).
// Then `applySlots` (lib/team.mjs) puts your answers in.
//
//   node lib/make.mjs <reference video> <new project folder> --idea "my idea" [--name my-video]
//        [--reader provider/model] [--model provider/model] [--candidates 3] [--writers a/x,b/y] [--no-lint]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeReference } from "./reference.mjs";
import { describeScenes } from "./reader.mjs";
import { makeVideo, hyperframesLint } from "./team.mjs";
import { paletteOfFiles, DEFAULT_PALETTE } from "./style.mjs";
import { captionsFor } from "./captions.mjs";

/** Runs the whole path. `ask` is the model (see lib/agents/ask.mjs). */
export async function makeFromReference({ reference, outDir, idea, name = "New video", ask, lint = null, workDir = null, candidates = 1, writerModels = [], voice = null, onProgress = () => {} }) {
  const work = workDir ?? path.join(outDir, ".reference");
  await mkdir(work, { recursive: true });
  onProgress("Taking the reference apart");
  const blueprint = await analyzeReference({ file: reference, outDir: work });
  onProgress(`Looking at the ${blueprint.scenes.length} parts of the reference`);
  const described = await describeScenes({ blueprint, dir: work, ask });
  // The reference's colours (never its pictures): the new video uses the same background, text and accent.
  const frames = blueprint.scenes.flatMap((s) => (s.frames ?? []).map((f) => path.join(work, f)));
  blueprint.style = (await paletteOfFiles(frames).catch(() => null)) ?? DEFAULT_PALETTE;
  onProgress(`Colours of the reference: background ${blueprint.style.background}, accent ${blueprint.style.accent}`);
  // Captions from your own recording (voice: { file, to }), if you gave one.
  let captions = [];
  let captionNote = null;
  if (voice?.file) {
    onProgress("Listening to your recording for captions");
    try {
      const c = await captionsFor({ file: voice.file, to: voice.to || null, ask: voice.to ? ask : null });
      captions = c.segments;
      captionNote = c.note;
    } catch (e) {
      captionNote = `No captions: ${e.message.split("\n")[0]}`;
    }
  }
  const made = await makeVideo({ blueprint: described.blueprint, idea, ask, outDir, lint, title: name, candidates, writerModels, captions, onProgress });
  if (captionNote) {
    made.captionNote = captionNote;
    onProgress(captionNote);
  }
  return { ...made, readerFailed: described.failed, scenes: blueprint.scenes.length };
}

// ---- command line ----
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { findOpenCode } = await import("./agents/opencode.mjs");
  const { askOpenCode } = await import("./agents/ask.mjs");
  const argv = process.argv.slice(2);
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  // The values that follow a flag are not positional arguments.
  const values = new Set(["--idea", "--name", "--reader", "--model", "--candidates", "--writers"].filter((f) => argv.includes(f)).map((f) => argv[argv.indexOf(f) + 1]));
  const [reference, outDir] = argv.filter((a) => !a.startsWith("--") && !values.has(a));
  const idea = opt("--idea");
  if (!reference || !outDir || !idea) {
    console.error('Usage: node lib/make.mjs <reference video> <new project folder> --idea "my idea" [--name my-video] [--reader provider/model] [--model provider/model] [--no-lint]');
    process.exit(1);
  }
  const bin = findOpenCode();
  if (!bin) {
    console.error("OpenCode isn't installed on this computer, so the team has no model to ask.");
    process.exit(1);
  }
  const model = opt("--model");
  const ask = askOpenCode({ bin, cwd: path.resolve(outDir), models: { default: model, reader: opt("--reader") ?? model } });
  const lint = argv.includes("--no-lint") ? null : (file) => hyperframesLint(file);
  const candidates = Number(opt("--candidates") ?? 1) || 1;
  // Competing models: --writers a/x,b/y gives each try a different model.
  const writerModels = opt("--writers")?.split(",").map((m) => m.trim()).filter(Boolean) ?? [];
  makeFromReference({ reference: path.resolve(reference), outDir: path.resolve(outDir), idea, name: opt("--name") ?? "New video", ask, lint, candidates, writerModels, onProgress: (m) => console.log(m) })
    .then((r) => {
      if (!r.ok) {
        console.error(`Not made (${r.stage}): ${r.error}`);
        process.exit(2);
      }
      console.log(`Made ${r.file} from ${r.scenes} parts.`);
      if (r.readerFailed.length) console.log(`The reader couldn't describe: ${r.readerFailed.map((f) => f.id).join(", ")}`);
      if (r.questions.length) console.log(`Questions for you (in slots.json): ${r.questions.map((q) => q.question).join(" | ")}`);
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
