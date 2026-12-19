# Final Phase Lite: notes for Claude Code

This folder is Final Phase Lite, a free window for videos made with Claude Code or OpenCode. Someone downloaded it and opened it
here, most likely to install it.

## When the user asks to install it ("install this for me", "set this up")

1. Run `node install.mjs` in this folder. It checks the computer (Node 20+, Claude Code or OpenCode, FFmpeg, npx) and adds the
   `final-phase-lite` skill to Claude Code. It changes nothing else: no settings, no other files.
2. Tell the user what it found, in plain words. If something is missing, give the exact fix it printed. FFmpeg is only
   needed to render; watching and sending notes work without it.
3. Then tell them how to use it: open Claude Code in any folder where they make a video and say
   "open Final Phase Lite". It opens in the browser.

There is nothing to `npm install`: it has no dependencies.

## To remove it

`node install.mjs --remove` takes the skill out of Claude Code. Then the folder can be deleted.

## If they want to try it right away

Start it on a video folder in the background: `node server.mjs "<that folder>"`. If they don't have a video yet, offer
to make a short HyperFrames one with them first (`npx hyperframes init`), then open it.

## Changing the tool itself

- `server.mjs`: the local server (127.0.0.1 only). It serves the window and the project's files, follows the AI's
  session to show progress and cost, and sends notes from the window.
- `lib/agents/claude.mjs`: Claude Code (`claude -p`, its session logs in ~/.claude/projects, plan limits).
- `lib/agents/opencode.mjs`: OpenCode (`opencode run`, its sessions in ~/.local/share/opencode/opencode.db read with
  node:sqlite, its models and prices from `opencode models --verbose`).
- `lib/media.mjs`: FFmpeg and FFprobe: a video's facts, its silences, and the cut that keeps the speech.
- `lib/import.mjs`: turns a raw video in the folder into a project (`<name>/index.html` plus `media/`). The original is
  copied and never changed. `POST /api/import` and `node lib/import.mjs` both use it.
- `lib/reference.mjs`: takes a reference video apart (cuts, parts, a still of each part) into `blueprint.json`.
- `lib/team.mjs`: a team of small agents (planner, writer) that makes a new video in the reference's style from the
  user's idea. Each answer is checked by code and retried with the reason; the composition is checked by HyperFrames.
- `lib/reader.mjs`: looks at the two stills of each part of the reference and writes down the words, the things and the
  motion (needs a model that sees pictures).
- `lib/make.mjs`: the whole path from a reference video and the user's idea to a new project (`node lib/make.mjs`).
- `lib/agents/ask.mjs`: how every role asks a model: `opencode run --format json`, pictures with `-f`, the message after `--`.
- `lib/motion.mjs`: the motion presets (fadeIn, slideUp, popIn, wipe, stagger, sweep, pulse). A model picks a name with
  `data-anim`, and this code writes the GSAP tweens on one timeline (`window.__timelines.main`). GSAP is vendored in
  `vendor/gsap` (see its NOTICE.md for the license).
- `public/make.html` and `public/make.js`: the page at `/make` that makes a video from a reference and an idea, follows
  the progress, and takes the user's answers (text, or a picture saved into the folder). Its API: `POST /api/make`,
  `POST /api/slots`; the job is in `/api/state` as `make`.
- Best of several: `writeScene` takes `candidates`; each try is checked, the one that scores best against the plan wins.
- `lib/style.mjs`: the reference's palette (background, text, accent), read from its stills. Only colours are taken.
- `lib/audio.mjs`: sound made by FFmpeg (whoosh, click, riser, hit) and a music bed, plus the caption elements.
- `lib/captions.mjs` and `lib/whisper.py`: the speech of the user's recording (faster-whisper, run locally) as captions,
  optionally translated by a model (one list at a time, checked for length).
- Competing models: `writerModels` gives each try a different model; the winner says which model wrote it.
- `lib/transcript.mjs`: turns those logs into steps. Both formats are the tools' own and may change; anything unknown
  is skipped.
- `public/`: the window (plain HTML, CSS and JavaScript, no build step).
- `npm test` runs the checks.
