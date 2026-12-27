import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paths } from "./config.ts";
import { db, getJob, monthKey, now } from "./db.ts";
import { libraryPath } from "./library.ts";

// ffmpeg: the copy in .runtime (Linux server) first, then whatever is installed on the machine.
const here = path.dirname(fileURLToPath(import.meta.url));
export function findFfmpeg(): string | null {
  const local = path.join(here, "..", ".runtime", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (fs.existsSync(local)) return local;
  return spawnSync("ffmpeg", ["-version"]).status === 0 ? "ffmpeg" : null;
}

export function findFfprobe(): string | null {
  const local = path.join(here, "..", ".runtime", process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  if (fs.existsSync(local)) return local;
  return spawnSync("ffprobe", ["-version"]).status === 0 ? "ffprobe" : null;
}

export function videoFps(file: string): number {
  const bin = findFfprobe();
  if (!bin) return 30;
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", file], { encoding: "utf8" });
  const [a, b] = String(r.stdout).trim().split("/").map(Number);
  const fps = b ? a / b : a;
  return fps > 1 && fps <= 240 ? fps : 30;
}

export function hasAudio(file: string): boolean {
  const bin = findFfprobe();
  if (!bin) return true;
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { encoding: "utf8" });
  return String(r.stdout).trim().length > 0;
}

/** After setpts ffmpeg forgets the frame rate and would time the pictures at 25 a second. */
const frameClock = (fps: number) => ["-enc_time_base:v", `1/${fps}`];

/** ffmpeg args that cut a video exactly at frame K (part 1 = frames before K, part 2 = frame K onward), audio at the same instant. */
export function frameCutArgs(src: string, k: number, fps: number, part: 1 | 2, variable = !steadyFrames(src)): string[] {
  const t = (k / fps).toFixed(6);
  const v = part === 1 ? `trim=end_frame=${k},setpts=PTS-STARTPTS` : `trim=start_frame=${k},setpts=PTS-STARTPTS`;
  const a = part === 1 ? `atrim=end=${t},asetpts=PTS-STARTPTS` : `atrim=start=${t},asetpts=PTS-STARTPTS`;
  // Variable rate (screen and meeting recordings): frame numbers mean nothing until the rate is made constant.
  return ["-vsync", "0", ...frameClock(fps), "-vf", variable ? `fps=${fps},${v}` : v, ...(hasAudio(src) ? ["-af", a] : []), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac"];
}

// Long video parts are encoded in blocks of this many seconds, so there is progress to show all the way.
const BLOCK_SEC = 20;

/** Frame count of a constant-rate video, or 0 when frames can't be found by time (variable rate): then it is cut in one run. */
function steadyFrames(src: string): number {
  const bin = findFfprobe();
  if (!bin) return 0;
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,avg_frame_rate,nb_frames", "-of", "json", src], { encoding: "utf8" });
  const s = r.status === 0 ? JSON.parse(r.stdout).streams?.[0] : null;
  const rate = (v: string) => { const [a, b] = String(v).split("/").map(Number); return b ? a / b : a; };
  if (!s || !(Math.abs(rate(s.r_frame_rate) - rate(s.avg_frame_rate)) < 0.001)) return 0;
  return Number(s.nb_frames) || 0;
}

function videoSeconds(src: string): number {
  const bin = findFfprobe();
  if (!bin) return 0;
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0", src], { encoding: "utf8" });
  return Number(String(r.stdout).trim()) || 0;
}

/** When each picture of the file appears, in seconds from the start of the file, in order. */
function frameTimes(src: string): number[] {
  const bin = findFfprobe();
  if (!bin) return [];
  const r = spawnSync(bin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time:format=start_time", "-of", "json", src], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error("לא הצלחתי לקרוא את הקובץ");
  const j = JSON.parse(r.stdout);
  const start = Number(j.format?.start_time) || 0;
  return j.packets.map((p: { pts_time: string }) => Number(p.pts_time) - start).filter(Number.isFinite).sort((a: number, b: number) => a - b);
}

/** How many blocks each part takes: part 1 = frames before k, part 2 = frame k onward. */
function blockPlan(total: number, k: number, fps: number, blockSec: number) {
  const size = Math.max(1, Math.round(blockSec * fps));
  const ranges = (from: number, to: number) => Array.from({ length: Math.ceil((to - from) / size) }, (_, i) => [from + i * size, Math.min(from + (i + 1) * size, to)]);
  return [ranges(0, k), ranges(k, total)];
}

/** Writes one part block by block and joins the blocks without encoding again. Sound is made in one piece, so it has no seams. */
async function cutInBlocks(bin: string, src: string, out: string, ranges: number[][], k: number, fps: number, part: 1 | 2, variable: boolean, step: () => void) {
  const tmp = fs.mkdtempSync(path.join(path.dirname(out), ".blocks-"));
  try {
    const times = variable ? frameTimes(src) : [];
    const names: string[] = [];
    for (const [i, [from, to]] of ranges.entries()) {
      const name = `b${i}.mp4`;
      const toEnd = part === 2 && i === ranges.length - 1; // the very last block takes whatever is left
      let seek: string[], pick: string[];
      if (variable) {
        // Start at the picture that is on screen when the block begins, however long ago it appeared. Putting the
        // original times back before fps makes every block round exactly like one run over the whole file.
        const onScreen = times.findLast((t) => t <= from / fps) ?? 0;
        const at = Math.max(0, onScreen - 0.001);
        seek = at ? ["-ss", at.toFixed(6)] : [];
        // after fps one tick is one frame, so the window is given in whole frames (seconds round off by one)
        const window = `start_pts=${from}${toEnd ? "" : `:end_pts=${to}`}`;
        pick = ["-vf", `setpts=PTS+${at.toFixed(6)}/TB,fps=${fps},trim=${window},setpts=PTS-STARTPTS`];
      } else {
        // half a frame early: seeking then lands exactly on frame `from`
        seek = from ? ["-ss", ((from - 0.5) / fps).toFixed(6)] : [];
        pick = toEnd ? [] : ["-frames:v", String(to - from)];
      }
      await run(bin, ["-y", ...seek, "-i", src, "-an", "-vsync", "0", ...frameClock(fps), ...pick,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", path.join(tmp, name)]);
      names.push(name);
      step();
    }
    const list = path.join(tmp, "list.txt");
    // state how long each block lasts: the one ffmpeg reads from the file can be a frame short, which shifts all that follows
    fs.writeFileSync(list, names.map((n, i) => `file '${n}'\nduration ${((ranges[i][1] - ranges[i][0]) / fps).toFixed(6)}`).join("\n"));
    const t = (k / fps).toFixed(6);
    let sound: string[] = [];
    if (hasAudio(src)) {
      const a = path.join(tmp, "a.m4a");
      await run(bin, ["-y", "-i", src, "-vn", "-af", part === 1 ? `atrim=end=${t},asetpts=PTS-STARTPTS` : `atrim=start=${t},asetpts=PTS-STARTPTS`, "-c:a", "aac", a]);
      sound = ["-i", a, "-map", "0:v", "-map", "1:a"];
    }
    await run(bin, ["-y", "-f", "concat", "-safe", "0", "-i", list, ...sound, "-c", "copy", "-movflags", "+faststart", out]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Writes both parts of a video cut at frame k to `outs`, in blocks when the file is long. */
export async function cutVideo(bin: string, src: string, outs: string[], k: number, fps: number, onProgress: Progress = () => {}, blockSec = BLOCK_SEC) {
  const steady = steadyFrames(src);
  const total = steady || Math.round(videoSeconds(src) * fps);
  if (total && k >= total) throw new Error("הנקודה שנבחרה חורגת מאורך הקובץ");
  if (total > 2 * blockSec * fps) {
    const plan = blockPlan(total, k, fps, blockSec);
    const all = plan[0].length + plan[1].length;
    let done = 0;
    onProgress(0, all);
    for (const part of [1, 2] as const) await cutInBlocks(bin, src, outs[part - 1], plan[part - 1], k, fps, part, !steady, () => onProgress(++done, all));
    return;
  }
  for (const part of [1, 2] as const) {
    await run(bin, ["-y", "-i", src, ...frameCutArgs(src, k, fps, part, !steady), outs[part - 1]]);
    onProgress(part, 2);
  }
}

export type Progress = (done: number, total: number) => void;

export function run(bin: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-600)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg נכשל: ${err.trim().split("\n").pop()}`))));
  });
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 60) || "file";

/**
 * Splits one output of a finished job at `at` seconds into two NEW files, each its own job (so each can be
 * renamed, archived or deleted on its own). Files are named "<original>_split_<n>.<ext>"; the original stays.
 */
export async function splitOutput(jobId: string, index: number, at: number, onProgress?: Progress) {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg לא מותקן במחשב הזה. התקיני אותו (למשל brew install ffmpeg) ונסי שוב.");
  const job = getJob(jobId);
  const out = job && (JSON.parse(job.outputs ?? "[]") as { path: string; kind: string }[])[index];
  if (!job || !out) throw new Error("הקובץ לא נמצא");
  if (out.kind !== "video" && out.kind !== "audio") throw new Error("אפשר לפצל רק וידאו או אודיו");
  if (!(at > 0)) throw new Error("נקודת הפיצול צריכה להיות גדולה מאפס");
  const src = libraryPath(out.path);
  const ext = path.extname(src);
  const original = job.title || path.basename(src, ext);
  const base = safeName(original);
  const month = monthKey();
  const dir = path.join(paths.library, month);
  fs.mkdirSync(dir, { recursive: true });

  // Numbering continues per original name, so splitting the same file again never overwrites earlier parts.
  let n = 0;
  const nextFree = () => {
    while (fs.existsSync(path.join(dir, `${base}_split_${++n}${ext}`))) { /* keep counting */ }
    return n;
  };
  const numbers = [nextFree(), nextFree()];
  const t = at.toFixed(3);
  // Video is cut on an exact frame number (no rounding games); audio files are cut by time.
  const fps = out.kind === "video" ? videoFps(src) : 0;
  const frame = out.kind === "video" ? Math.ceil(at * fps - 1e-6) : 0;
  if (out.kind === "video" && frame < 1) throw new Error("נקודת הפיצול קרובה מדי לתחילת הקובץ");
  const cut = (part: 1 | 2) => (out.kind === "video" ? frameCutArgs(src, frame, fps, part) : part === 1 ? ["-t", t] : ["-ss", t]);
  const parts = [
    { n: numbers[0], file: path.join(dir, `${base}_split_${numbers[0]}${ext}`), args: cut(1) },
    { n: numbers[1], file: path.join(dir, `${base}_split_${numbers[1]}${ext}`), args: cut(2) },
  ];
  // Reserve both names now: a long split writes its files only at the end, and another split must not take them.
  for (const k of numbers) fs.writeFileSync(path.join(dir, `${base}_split_${k}${ext}`), "", { flag: "wx" });
  try {
    if (out.kind === "video") await cutVideo(bin, src, parts.map((p) => p.file), frame, fps, onProgress);
    else for (const p of parts) await run(bin, ["-y", "-i", src, ...p.args, p.file]);
    for (const p of parts) if (!fs.existsSync(p.file) || fs.statSync(p.file).size < (out.kind === "video" ? 2000 : 1)) throw new Error("הנקודה שנבחרה חורגת מאורך הקובץ");
  } catch (e) {
    for (const p of parts) fs.rmSync(p.file, { force: true });
    throw e;
  }
  const t0 = now();
  const insert = db.prepare(
    `INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, cost_actual, outputs, parent_id, created_at, finished_at, month, title)
     VALUES (?, 'split', ?, ?, '[]', 'done', 'local', 0, 0, ?, ?, ?, ?, ?, ?)`,
  );
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  return parts.map((p, k) => {
    const id = ids[k];
    const title = `${original} · split ${p.n}`;
    // pair / part / index let "move a frame" re-cut the same two files later.
    insert.run(id, `split ${p.n} של ${original} (נקודת פיצול ${t} שניות)`, JSON.stringify({ at, frame, source: jobId, index, part: k + 1, pair: ids[1 - k] }),
      JSON.stringify([{ path: path.relative(paths.library, p.file), kind: out.kind }]), jobId, t0, t0, month, title);
    return getJob(id)!;
  });
}

/**
 * Moves the cut by exactly one frame. direction -1: the last frame of part 1 goes to the start of part 2;
 * direction +1: the first frame of part 2 goes to the end of part 1. Both files are re-cut from the original.
 */
export async function shiftSplit(partOneId: string, direction: number, onProgress?: Progress) {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg לא מותקן במחשב הזה.");
  const a = getJob(partOneId);
  const pa = a && JSON.parse(a.params);
  const b = pa?.pair ? getJob(pa.pair) : undefined;
  if (!a || !b || pa.part !== 1 || a.deleted || b.deleted) throw new Error("אי אפשר להזיז פריים: הקטעים לא נמצאו");
  const source = getJob(pa.source);
  const srcOut = source && (JSON.parse(source.outputs ?? "[]") as { path: string; kind: string }[])[Number(pa.index ?? 0)];
  if (!srcOut) throw new Error("קובץ המקור נמחק, אי אפשר להזיז פריים");
  if (srcOut.kind !== "video") throw new Error("הזזת פריים אפשרית רק בוידאו");
  const src = libraryPath(srcOut.path);
  const fps = videoFps(src);
  const frame = (pa.frame ?? Math.ceil(Number(pa.at) * fps - 1e-6)) + (direction > 0 ? 1 : -1);
  if (frame < 1) throw new Error("אין עוד פריימים בקטע 1");
  const at = frame / fps; // the instant between the last frame of part 1 and the first of part 2
  const outA = libraryPath((JSON.parse(a.outputs!) as { path: string }[])[0].path);
  const outB = libraryPath((JSON.parse(b.outputs!) as { path: string }[])[0].path);
  const t = at.toFixed(4);
  const tmpA = outA.replace(/(\.[^./\\]+)$/, ".tmp$1");
  const tmpB = outB.replace(/(\.[^./\\]+)$/, ".tmp$1");
  try {
    await cutVideo(bin, src, [tmpA, tmpB], frame, fps, onProgress);
    if (!fs.existsSync(tmpB) || fs.statSync(tmpB).size < 2000) throw new Error("אין עוד פריימים בקטע 2");
  } catch (e) {
    fs.rmSync(tmpA, { force: true });
    fs.rmSync(tmpB, { force: true });
    throw e;
  }
  // the cut can take minutes; a part deleted meanwhile must not come back
  if ([a, b].some((j) => getJob(j.id)?.deleted !== 0)) {
    fs.rmSync(tmpA, { force: true });
    fs.rmSync(tmpB, { force: true });
    throw new Error("אחד הקטעים נמחק בזמן ההזזה, ולכן לא שונה כלום");
  }
  fs.renameSync(tmpA, outA);
  fs.renameSync(tmpB, outB);
  for (const j of [a, b]) {
    const params = JSON.parse(j.params);
    params.at = at;
    params.frame = frame;
    db.prepare("UPDATE jobs SET params = ?, prompt = ? WHERE id = ?").run(
      JSON.stringify(params), j.prompt.replace(/\(נקודת פיצול [^)]*\)/, `(נקודת פיצול ${t} שניות)`), j.id);
  }
  return [getJob(a.id)!, getJob(b.id)!];
}
