import { cleanText } from "./labels.ts";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paths } from "./config.ts";
import { db, getJob, monthKey, now } from "./db.ts";
import { libraryPath } from "./library.ts";
import { findFfmpeg, findFfprobe, run } from "./split.ts";
import { cleanTransition } from "./transitions.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
type Info = { w: number; h: number; dur: number; audio: boolean; fps: number };
function info(bin: string, file: string): Info {
  const r = spawnSync(bin, ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("לא הצלחתי לקרוא את אחד הקבצים");
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s: any) => s.codec_type === "video");
  if (!v) throw new Error("אפשר לחבר רק קבצי וידאו");
  const [fa, fb] = String(v.r_frame_rate || "30/1").split("/").map(Number);
  const fps = fb ? fa / fb : fa;
  return { w: v.width, h: v.height, dur: Number(j.format.duration) || 0, fps: fps > 1 && fps <= 240 ? fps : 30, audio: j.streams.some((s: any) => s.codec_type === "audio") };
}

export type JoinItem = { jobId: string; index: number; trimStart?: number; trimEnd?: number; transition?: string; transitionDur?: number };
export type Clip = Info & { file: string; s: number; e: number; frames: number; len: number; transition?: string; transitionDur?: number };

const FPS = 30;

function loadClips(probe: string, items: JoinItem[], replaceId?: string): Clip[] {
  return items.map((item) => {
    const { jobId, index, trimStart = 0, trimEnd = 0 } = item;
    if (jobId === replaceId) throw new Error("אי אפשר לשלב בחיבור את הקובץ המחובר עצמו");
    const job = getJob(jobId);
    const out = job && !job.deleted && (JSON.parse(job.outputs ?? "[]") as { path: string; kind: string }[])[index];
    if (!job || !out) throw new Error("אחד הקבצים בחיבור נמחק או לא נמצא");
    if (out.kind !== "video") throw new Error("אפשר לחבר רק קבצי וידאו");
    const file = libraryPath(out.path);
    const meta = info(probe, file);
    const frames = Math.round(meta.dur * meta.fps);
    const s = Math.max(0, Math.floor(trimStart));
    const e = frames - Math.max(0, Math.floor(trimEnd));
    if (e - s < 1) throw new Error("הקיצוץ משאיר קליפ בלי פריימים. הקטיני את הקיצוץ");
    return { file, ...meta, s, e, frames, len: (e - s) / meta.fps, ...cleanTransition(item) };
  });
}

// Everything is matched to one size (the first clip's) so differing resolutions and silent clips still join cleanly.
export function buildFilters(clips: Clip[], W: number, H: number): string[] {
  const smooth = clips.some((c, i) => i > 0 && c.transition); // without transitions the graph is a plain concat
  const filters: string[] = [];
  const lens = clips.map((c) => (smooth ? Math.max(1, Math.round(c.len * FPS)) / FPS : c.len));
  clips.forEach((c, i) => {
    const cut = c.s > 0 || c.e < c.frames ? `trim=start_frame=${c.s}:end_frame=${c.e},setpts=PTS-STARTPTS,` : "";
    // transitions are placed by time, so picture and sound of every clip get exactly the same length
    const exact = smooth ? `,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${Math.round(lens[i] * FPS)},setpts=PTS-STARTPTS,fps=${FPS},settb=AVTB` : "";
    const aexact = smooth ? `,apad,atrim=duration=${lens[i].toFixed(6)}` : "";
    filters.push(`[${i}:v]${cut}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p${exact}[v${i}]`);
    const acut = c.s > 0 || c.e < c.frames ? `atrim=start=${(c.s / c.fps).toFixed(6)}:end=${(c.e / c.fps).toFixed(6)},asetpts=PTS-STARTPTS,` : "";
    filters.push(c.audio
      ? `[${i}:a]${acut}aresample=48000,aformat=channel_layouts=stereo${aexact}[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${lens[i].toFixed(6)}[a${i}]`);
  });
  if (!smooth) {
    filters.push(`${clips.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${clips.length}:v=1:a=1[v][a]`);
    return filters;
  }
  let v = "v0", a = "a0", total = lens[0];
  for (let i = 1; i < clips.length; i++) {
    const { transition } = clips[i];
    const d = transition ? clips[i].transitionDur! : 0;
    const nv = i === clips.length - 1 ? "v" : `jv${i}`;
    const na = i === clips.length - 1 ? "a" : `ja${i}`;
    if (transition) {
      filters.push(`[${v}][v${i}]xfade=transition=${transition}:duration=${d}:offset=${(total - d).toFixed(6)},fps=${FPS},settb=AVTB[${nv}]`);
      filters.push(`[${a}][a${i}]acrossfade=d=${d}[${na}]`);
    } else {
      filters.push(`[${v}][${a}][v${i}][a${i}]concat=n=2:v=1:a=1[c${i}][${na}]`);
      filters.push(`[c${i}]fps=${FPS},settb=AVTB[${nv}]`);
    }
    total += lens[i] - d;
    v = nv; a = na;
  }
  return filters;
}

// A clip has to be long enough for the transitions on both of its sides.
export function checkTransitions(clips: Clip[]) {
  clips.forEach((c, i) => {
    const before = i > 0 && c.transition ? c.transitionDur! : 0;
    const after = clips[i + 1]?.transition ? clips[i + 1].transitionDur! : 0;
    if ((before || after) && c.len < before + after)
      throw new Error(`קליפ ${i + 1} קצר מדי (${c.len.toFixed(2)} שנ׳) למעברים שמשני צדדיו. בחרי מעבר קצר יותר או הקטיני את הקיצוץ`);
  });
}

const sizeOf = (c: Info) => ({ W: c.w - (c.w % 2), H: c.h - (c.h % 2) });

const encode = (bin: string, clips: Clip[], filters: string[], out: string) =>
  run(bin, ["-y", ...clips.flatMap((c) => ["-i", c.file]), "-filter_complex", filters.join(";"), "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-movflags", "+faststart", out]);

/** A short, small clip around the transition into item `at` (end of the one before + its start). Not added to the library. */
export async function previewTransition(items: JoinItem[], at: number): Promise<Buffer> {
  const bin = findFfmpeg();
  const probe = findFfprobe();
  if (!bin || !probe) throw new Error("ffmpeg לא מותקן במחשב הזה");
  if (!Number.isInteger(at) || at < 1 || at >= items.length) throw new Error("אין מעבר להציג במקום הזה");
  const [first, a, b] = loadClips(probe, [items[0], items[at - 1], items[at]]);
  const d = b.transition ? b.transitionDur! : 0;
  for (const [c, n] of [[a, at], [b, at + 1]] as const)
    if (c.len < d) throw new Error(`קליפ ${n} קצר מדי למעבר הזה. בחרי מעבר קצר יותר`);
  a.s = Math.max(a.s, a.e - Math.ceil((d + 1) * a.fps));
  b.e = Math.min(b.e, b.s + Math.ceil((d + 1) * b.fps));
  for (const c of [a, b]) c.len = (c.e - c.s) / c.fps;
  const full = sizeOf(first);
  const k = Math.min(1, 640 / Math.max(full.W, full.H));
  const W = Math.round((full.W * k) / 2) * 2, H = Math.round((full.H * k) / 2) * 2;
  const tmp = path.join(os.tmpdir(), `studio-preview-${crypto.randomUUID()}.mp4`);
  try {
    await encode(bin, [a, b], buildFilters([a, b], W, H), tmp);
    return fs.readFileSync(tmp);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Joins finished video outputs one after another, each entering with its own transition or a hard cut. Each clip may
 * lose whole frames at its start (`trimStart`) and end (`trimEnd`). With `replaceId` (a job made by an earlier join)
 * that file is rebuilt in place with the new order, instead of creating another file.
 */
export async function joinOutputs(items: JoinItem[], title?: string, replaceId?: string) {
  const bin = findFfmpeg();
  const probe = findFfprobe();
  if (!bin || !probe) throw new Error("ffmpeg לא מותקן במחשב הזה. התקיני אותו (למשל brew install ffmpeg) ונסי שוב.");
  if (items.length < 1) throw new Error("צריך לפחות קובץ אחד");
  if (items.length > 60) throw new Error("אפשר לחבר עד 60 קבצים בכל פעם");
  const target = replaceId ? getJob(replaceId) : undefined;
  if (replaceId && (!target || target.model !== "join" || target.deleted)) throw new Error("הקובץ המחובר לא נמצא, אפשר לשמור כקובץ חדש");
  const clips = loadClips(probe, items, replaceId);
  checkTransitions(clips);
  const { W, H } = sizeOf(clips[0]);
  const filters = buildFilters(clips, W, H);

  const month = monthKey();
  const id = target ? target.id : crypto.randomUUID();
  let file: string;
  if (target) {
    file = libraryPath((JSON.parse(target.outputs ?? "[]") as { path: string }[])[0].path);
  } else {
    const dir = path.join(paths.library, month);
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}_join_${id.slice(0, 6)}.mp4`);
  }
  const tmp = file.replace(/\.mp4$/, ".tmp.mp4");
  try {
    await encode(bin, clips, filters, tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const t0 = now();
  const name = cleanText(title);
  if (target) {
    db.prepare("UPDATE jobs SET params = ?, finished_at = ?, title = COALESCE(?, title), prompt = ? WHERE id = ?")
      .run(JSON.stringify({ sources: items }), t0, name || null, name ? name : target.prompt, id);
  } else {
    const label = name || (clips.length === 1 ? "ייצוא של קובץ אחד" : `חיבור של ${clips.length} קבצים`);
    db.prepare(
      `INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, cost_actual, outputs, created_at, finished_at, month, title)
       VALUES (?, 'join', ?, ?, '[]', 'done', 'local', 0, 0, ?, ?, ?, ?, ?)`,
    ).run(id, label, JSON.stringify({ sources: items }), JSON.stringify([{ path: path.relative(paths.library, file), kind: "video" }]), t0, t0, month, label);
  }
  return getJob(id)!;
}
