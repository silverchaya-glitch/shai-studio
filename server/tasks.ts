// Long work the page does not wait for on one request: it gets an id back and polls until the work is done.
import crypto from "node:crypto";

export type Task = { status: "running" | "done" | "error"; done: number; total: number; result?: unknown; error?: string };
const tasks = new Map<string, Task>();
const running = new Map<string, { id: string; request: string }>(); // one job per file at a time

/** Asking again for the same thing joins the running task; asking for something else on the same file is refused. */
export function startTask(key: string, request: string, work: (progress: (done: number, total: number) => void) => Promise<unknown>): string {
  const active = running.get(key);
  if (active && active.request !== request) throw new Error("כבר רצה פעולה על הקובץ הזה. חכי שתסתיים ונסי שוב");
  if (active) return active.id;
  const id = crypto.randomUUID();
  const task: Task = { status: "running", done: 0, total: 0 };
  tasks.set(id, task);
  running.set(key, { id, request });
  Promise.resolve()
    .then(() => work((done, total) => Object.assign(task, { done, total })))
    .then((result) => Object.assign(task, { status: "done", result }), (e) => Object.assign(task, { status: "error", error: e.message }))
    .finally(() => {
      running.delete(key);
      setTimeout(() => tasks.delete(id), 60 * 60 * 1000).unref();
    });
  return id;
}

export const getTask = (id: string) => tasks.get(id);
