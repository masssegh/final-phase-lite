// Motion presets: the only motions a part of the new video can use. A model picks a preset by name (data-anim="slideUp"),
// and this code writes the GSAP tween for it. So the model never writes animation code, and a wrong name is refused
// by the checks rather than breaking the video.
//
// The composition registers one GSAP timeline as window.__timelines.main, which is what the HyperFrames runtime plays,
// seeks and renders.

/** Each preset: the state it starts from and the state it ends in, and how long it takes by default. */
export const PRESETS = {
  fadeIn: { from: { opacity: 0 }, to: { opacity: 1 }, duration: 0.5, ease: "power2.out" },
  slideUp: { from: { opacity: 0, y: 60 }, to: { opacity: 1, y: 0 }, duration: 0.6, ease: "power3.out" },
  slideLeft: { from: { opacity: 0, x: -90 }, to: { opacity: 1, x: 0 }, duration: 0.6, ease: "power3.out" },
  popIn: { from: { opacity: 0, scale: 0.6 }, to: { opacity: 1, scale: 1 }, duration: 0.5, ease: "back.out(1.7)" },
  wipe: { from: { clipPath: "inset(0 100% 0 0)" }, to: { clipPath: "inset(0 0% 0 0)" }, duration: 0.6, ease: "power2.inOut" },
  // Each child of the element appears one after the other (words, bullet lines, icons).
  stagger: { from: { opacity: 0, y: 30 }, to: { opacity: 1, y: 0 }, duration: 0.45, ease: "power2.out", children: true, stagger: 0.12 },
  // A highlight that sweeps in behind the element (its background must be a gradient, the writer's job).
  sweep: { from: { backgroundSize: "0% 100%" }, to: { backgroundSize: "100% 100%" }, duration: 0.5, ease: "power1.inOut" },
  // A small beat: grows slightly and comes back, to stress a word.
  pulse: { from: { scale: 1 }, to: { scale: 1.06 }, duration: 0.4, ease: "sine.inOut", yoyo: true, repeat: 1 },
};

export const PRESET_NAMES = Object.keys(PRESETS);

/** The attribute values a part may use. Anything else is refused by the writer's check. */
export const isPreset = (name) => Object.prototype.hasOwnProperty.call(PRESETS, name);

const q = (sel) => JSON.stringify(sel);

/**
 * Finds every element with data-anim in a part's HTML, gives it a unique data-anim-id, and returns the tweens that
 * play it. `start` is when the part starts in the video; `data-anim-at` (seconds into the part) moves the motion later.
 * `counter` keeps the ids unique across parts. Returns { html, tweens, counter }.
 */
export function prepareMotion({ html, start, duration, counter = 0 }) {
  const tweens = [];
  let n = counter;
  const out = html.replace(/<([a-z0-9]+)(\s[^>]*?)?>/gi, (tag, name, attrs = "") => {
    const m = attrs.match(/\sdata-anim="([a-zA-Z]+)"/);
    if (!m) return tag;
    const preset = m[1];
    if (!isPreset(preset)) return tag;
    n += 1;
    const id = `a${n}`;
    const at = Number(attrs.match(/\sdata-anim-at="([\d.]+)"/)?.[1] ?? 0);
    const offset = Math.min(Math.max(0, at), Math.max(0, duration - 0.1));
    tweens.push({ id, preset, at: start + offset, duration: Math.min(PRESETS[preset].duration, Math.max(0.1, duration - offset)) });
    // The tag keeps everything it had, plus the id the timeline uses.
    return tag.replace(new RegExp(`<${name}`, "i"), `<${name} data-anim-id="${id}"`);
  });
  return { html: out, tweens, counter: n };
}

/** One GSAP tween for a preset on the element with that id. */
export function tweenCode({ id, preset, at, duration }) {
  const p = PRESETS[preset];
  const target = `[data-anim-id=${q(id)}]`;
  const sel = p.children ? `${target} > *` : target;
  const to = { ...p.to, duration: Number(duration.toFixed(3)), ease: p.ease, ...(p.stagger ? { stagger: p.stagger } : {}), ...(p.yoyo ? { yoyo: true, repeat: p.repeat } : {}) };
  return `tl.fromTo(${q(sel)}, ${JSON.stringify(p.from)}, ${JSON.stringify(to)}, ${Number(at.toFixed(3))});`;
}

/**
 * The script that registers the timeline. It runs after gsap is loaded. The timeline is as long as the video, so the
 * runtime knows how long to play and render.
 */
export function motionScript({ tweens, duration }) {
  const lines = tweens.map(tweenCode).join("\n  ");
  return `<script>
  window.__timelines = window.__timelines || {};
  (function () {
    var tl = gsap.timeline({ paused: true });
    tl.to({}, { duration: ${Number(duration.toFixed(3))} }, 0);
  ${lines}
    window.__timelines["main"] = tl;
  })();
</script>`;
}
