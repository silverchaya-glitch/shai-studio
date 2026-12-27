import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.STUDIO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
const { cutVideo, findFfmpeg, findFfprobe } = await import("../server/split.ts");
const { getTask, startTask } = await import("../server/tasks.ts");

const bin = findFfmpeg();
const probe = findFfprobe();

test("cutting in blocks keeps every frame in its place", { skip: !bin || !probe }, async () => {
  const dir = process.env.STUDIO_HOME!;
  const src = path.join(dir, "src.mp4");
  const made = spawnSync(bin!, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=7:s=320x240:r=30", "-f", "lavfi", "-i", "sine=d=7", "-shortest", "-c:v", "libx264", "-c:a", "aac", src]);
  assert.equal(made.status, 0);
  const outs = [path.join(dir, "1.mp4"), path.join(dir, "2.mp4")];
  const seen: number[] = [];
  const k = 100;
  await cutVideo(bin!, src, outs, k, 30, (done) => seen.push(done), 1);
  assert.equal(seen.at(-1), 8); // 4 blocks before the cut, 4 after
  for (const [file, from, count] of [[outs[0], 0, k], [outs[1], k, 210 - k]] as const) {
    // every frame is compared with the frame it should be; one frame off would score far lower
    const r = spawnSync(bin!, ["-i", file, "-i", src, "-lavfi", `[1:v]trim=start_frame=${from}:end_frame=${from + count},setpts=PTS-STARTPTS[ref];[0:v]setpts=PTS-STARTPTS[v];[v][ref]psnr`, "-f", "null", "-"], { encoding: "utf8" });
    assert.ok(Number(/min:([\d.]+)/.exec(r.stderr)?.[1]) > 30, r.stderr.slice(-300));
    const n = spawnSync(probe!, ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file], { encoding: "utf8" });
    assert.equal(Number(n.stdout.trim()), count);
  }
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".blocks-")).length, 0);
});

test("a variable-rate recording is cut at the right moment, in one run and in blocks", { skip: !bin || !probe }, async () => {
  const dir = fs.mkdtempSync(path.join(process.env.STUDIO_HOME!, "vfr-"));
  const src = path.join(dir, "src.mp4");
  // 7 seconds where only every 4th frame of 30 fps exists, like a meeting recording
  const made = spawnSync(bin!, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=7:s=320x240:r=30", "-f", "lavfi", "-i", "sine=d=7", "-vf", "select='not(mod(n,4))'", "-vsync", "vfr", "-c:v", "libx264", "-c:a", "aac", src]);
  assert.equal(made.status, 0);
  for (const blockSec of [1, 100]) {
    const outs = [path.join(dir, `1-${blockSec}.mp4`), path.join(dir, `2-${blockSec}.mp4`)];
    await cutVideo(bin!, src, outs, 100, 30, () => {}, blockSec);
    for (const [file, from, count] of [[outs[0], 0, 100], [outs[1], 100, 0]] as const) {
      const cut = count ? `start_frame=${from}:end_frame=${from + count}` : `start_frame=${from}`;
      const r = spawnSync(bin!, ["-i", file, "-i", src, "-lavfi", `[1:v]fps=30,trim=${cut},setpts=PTS-STARTPTS[ref];[0:v]setpts=PTS-STARTPTS[v];[v][ref]psnr=shortest=1`, "-f", "null", "-"], { encoding: "utf8" });
      assert.ok(Number(/min:([\d.]+)/.exec(r.stderr)?.[1]) > 30, `blocks of ${blockSec}s, ${file} ${r.stderr.slice(-300)}`);
      const d = spawnSync(probe!, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
      assert.ok(Math.abs(Number(d.stdout.trim()) - (count ? count / 30 : 7 - from / 30)) < 0.15, `${file}: ${d.stdout}`);
    }
  }
});

test("a picture that stays on screen for a long time is kept in the blocks after it", { skip: !bin || !probe }, async () => {
  const dir = fs.mkdtempSync(path.join(process.env.STUDIO_HOME!, "still-"));
  const src = path.join(dir, "src.mp4");
  // pictures for 3 seconds, nothing new for 40, then 5 more seconds
  const made = spawnSync(bin!, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=48:s=160x120:r=30", "-vf", "select='lt(t,3)+gt(t,43)'", "-vsync", "vfr", "-c:v", "libx264", src]);
  assert.equal(made.status, 0);
  const outs = [path.join(dir, "1.mp4"), path.join(dir, "2.mp4")];
  await cutVideo(bin!, src, outs, 1200, 30, () => {}, 10);
  for (const [file, cut] of [[outs[0], "end_frame=1200"], [outs[1], "start_frame=1200"]]) {
    const r = spawnSync(bin!, ["-i", file, "-i", src, "-lavfi", `[1:v]fps=30,trim=${cut},setpts=PTS-STARTPTS[ref];[0:v]setpts=PTS-STARTPTS[v];[v][ref]psnr=shortest=1`, "-f", "null", "-"], { encoding: "utf8" });
    assert.ok(Number(/min:([\d.]+)/.exec(r.stderr)?.[1]) > 30, `${file} ${r.stderr.slice(-300)}`);
  }
});

test("the same work asked twice runs once and reports its result", async () => {
  let runs = 0;
  const work = async () => ++runs;
  const a = startTask("k", "1", work);
  assert.equal(startTask("k", "1", work), a);
  assert.throws(() => startTask("k", "2", work));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([runs, getTask(a)!.status, getTask(a)!.result], [1, "done", 1]);
});
