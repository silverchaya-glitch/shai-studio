import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.STUDIO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
const { db } = await import("../server/db.ts");
const { paths } = await import("../server/config.ts");
const J = await import("../server/join.ts");
const P = await import("../server/projects.ts");
const { TRANSITIONS, cleanTransition } = await import("../server/transitions.ts");
const { findFfmpeg, findFfprobe } = await import("../server/split.ts");

const bin = findFfmpeg()!, probe = findFfprobe()!;
const make = (id: string, size: string, sound: boolean) => {
  fs.mkdirSync(path.join(paths.library, "t"), { recursive: true });
  const file = path.join(paths.library, "t", `${id}.mp4`);
  const audio = sound ? ["-f", "lavfi", "-i", "sine=duration=2", "-c:a", "aac"] : [];
  assert.equal(spawnSync(bin, ["-y", "-f", "lavfi", "-i", `testsrc=duration=2:size=${size}:rate=24`, ...audio, "-pix_fmt", "yuv420p", file]).status, 0);
  db.prepare(`INSERT INTO jobs (id, model, prompt, params, refs, status, provider, cost_estimate, created_at, month, outputs) VALUES (?, 'x', 'p', '{}', '[]', 'done', 'x', 0, '2026-01-01', '2026-01', ?)`)
    .run(id, JSON.stringify([{ path: `t/${id}.mp4`, kind: "video" }]));
};
const length = (file: string, stream: string) =>
  Number(spawnSync(probe, ["-v", "error", "-select_streams", stream, "-show_entries", "stream=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim());
const outputOf = (job: { outputs: string | null }) => path.join(paths.library, JSON.parse(job.outputs!)[0].path);

make("a", "320x180", true); make("b", "320x240", false); make("c", "320x180", true);
const item = (jobId: string, extra = {}) => ({ jobId, index: 0, ...extra });

test("only known transitions are kept, also in a project", () => {
  assert.deepEqual(cleanTransition({ transition: "nope" }), {});
  assert.deepEqual(cleanTransition({ transition: "fade", transitionDur: 9 }), { transition: "fade", transitionDur: 0.5 });
  const p = P.createProject({ seq: [item("a"), item("b", { transition: "zoomin", transitionDur: 1 })] });
  assert.equal(P.publicProject(p, true).state!.seq[1].transition, "zoomin");
});

test("every offered transition renders", async () => {
  for (const transition of TRANSITIONS) {
    const out = await J.previewTransition([item("a"), item("b", { transition, transitionDur: 0.25 })], 1);
    assert.ok(out.length > 1000, transition);
  }
});

test("a join with transitions and a cut is shorter by the overlaps, picture and sound alike", async () => {
  const job = await J.joinOutputs([item("a"), item("b", { transition: "fade", transitionDur: 0.5 }), item("c"), item("a", { transition: "slideleft", transitionDur: 1 })]);
  assert.ok(Math.abs(length(outputOf(job), "v:0") - 6.5) < 0.1);
  assert.ok(Math.abs(length(outputOf(job), "a:0") - 6.5) < 0.1);
});

test("hard cuts keep the full length", async () => {
  const job = await J.joinOutputs([item("a"), item("b")]);
  assert.ok(Math.abs(length(outputOf(job), "v:0") - 4) < 0.1);
});

test("a clip too short for its transitions is refused by name", async () => {
  await assert.rejects(J.joinOutputs([item("a"), item("b", { transition: "fade", transitionDur: 1, trimEnd: 30 }), item("c")]), /קליפ 2 קצר מדי/);
});
