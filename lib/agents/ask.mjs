// The one way the team talks to a model: `opencode run`, the program you installed, with the model picked for the role.
// It returns the model's text. Pictures go with `-f`, and the message goes last after `--`, so OpenCode can't take the
// message for another picture.
//
// The steps OpenCode prints as JSON lines (`--format json`): a "text" line carries the answer in part.text, an "error"
// line says what went wrong. Nothing else is needed for an answer.
import { spawn } from "node:child_process";

export const NAME = "OpenCode";

/**
 * `models`: which model answers each role, e.g. { planner: "opencode/beam-free", reader: "ollama/qwen2.5vl" }.
 * A role without its own model uses `models.default`.
 */
export function askOpenCode({ bin, cwd, models = {}, extraEnv = {}, timeoutMs = 10 * 60 * 1000 }) {
  return function ask(role, prompt, { images = [], model: override } = {}) {
    // `model` overrides the role's model for this one call: how competing models each get a try.
    const model = override ?? models[role] ?? models.default;
    const args = ["run", "--format", "json", "--dir", cwd, "--auto"];
    if (model) args.push("-m", model);
    for (const f of images) args.push("-f", f);
    args.push("--", prompt);
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { cwd, env: { ...process.env, ...extraEnv, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let text = "";
      let error = null;
      let buf = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          let e;
          try {
            e = JSON.parse(line);
          } catch {
            continue;
          }
          if (e.type === "text" && typeof e.part?.text === "string") text += e.part.text;
          if (e.type === "error") error = e.error?.data?.message ?? e.error?.message ?? "OpenCode stopped with an error.";
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c) => (stderr = (stderr + c).slice(-2000)));
      const timer = setTimeout(() => child.kill("SIGINT"), timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new Error(`Couldn't start OpenCode: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (error) return reject(new Error(String(error)));
        if (code !== 0) return reject(new Error(stderr.trim().split("\n").slice(-2).join(" ") || `OpenCode ended with code ${code}.`));
        if (!text.trim()) return reject(new Error("The model gave no answer."));
        resolve(text);
      });
    });
  };
}
