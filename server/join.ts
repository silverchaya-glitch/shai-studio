import { cleanText } from "./labels.ts";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paths } from "./config.ts";
import { db, getJob, monthKey, now } from "./db.ts";
import { libraryPath } from "./library.ts";
import { findFfmpeg, findFfprobe, run } from "./split.ts";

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

export type JoinItem = { jobId: string; index: number; trimStart?: number; trimEnd?: number };

/**
 * Joins finished video outputs one after another (hard cuts, no transitions). Each clip may lose whole frames at
 * its start (`trimStart`) and end (`trimEnd`). With `replaceId` (a job made by an earlier join) that file is rebuilt
 * in place with the new order, instead of creating another file.
 */
export async function joinOutputs(items: JoinItem[], title?: string, replaceId?: string) {
  const bin = findFfmpeg();
  const probe = findFfprobe();
  if (!bin || !probe) throw new Error("ffmpeg לא מותקן במחשב הזה. התקיני אותו (למשל brew install ffmpeg) ונסי שוב.");
  if (items.length < 2) throw new Error("צריך לפחות שני קבצים לחיבור");
  if (items.length > 60) throw new Error("אפשר לחבר עד 60 קבצים בכל פעם");
  const target = replaceId ? getJob(replaceId) : undefined;
  if (replaceId && (!target || target.model !== "join" || target.deleted)) throw new Error("הקובץ המחובר לא נמצא, אפשר לשמור כקובץ חדש");
  const clips = items.map(({ jobId, index, trimStart = 0, trimEnd = 0 }) => {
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
    return { file, ...meta, s, e, frames, len: (e - s) / meta.fps };
  });
  // Everything is matched to the first clip's size so differing resolutions and silent clips still join cleanly.
  const W = clips[0].w - (clips[0].w % 2);
  const H = clips[0].h - (clips[0].h % 2);
  const filters: string[] = [];
  clips.forEach((c, i) => {
    const cut = c.s > 0 || c.e < c.frames ? `trim=start_frame=${c.s}:end_frame=${c.e},setpts=PTS-STARTPTS,` : "";
    filters.push(`[${i}:v]${cut}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`);
    const acut = c.s > 0 || c.e < c.frames ? `atrim=start=${(c.s / c.fps).toFixed(6)}:end=${(c.e / c.fps).toFixed(6)},asetpts=PTS-STARTPTS,` : "";
    filters.push(c.audio
      ? `[${i}:a]${acut}aresample=48000,aformat=channel_layouts=stereo[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${c.len.toFixed(3)}[a${i}]`);
  });
  filters.push(`${clips.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${clips.length}:v=1:a=1[v][a]`);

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
    await run(bin, ["-y", ...clips.flatMap((c) => ["-i", c.file]), "-filter_complex", filters.join(";"), "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-movflags", "+faststart", tmp]);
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
    const label = name || `חיבור של ${clips.length} קבצים`;
    db.prepare(
      `INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, cost_actual, outputs, created_at, finished_at, month, title)
       VALUES (?, 'join', ?, ?, '[]', 'done', 'local', 0, 0, ?, ?, ?, ?, ?)`,
    ).run(id, label, JSON.stringify({ sources: items }), JSON.stringify([{ path: path.relative(paths.library, file), kind: "video" }]), t0, t0, month, label);
  }
  return getJob(id)!;
}
