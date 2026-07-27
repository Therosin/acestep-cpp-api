import { join } from "path";
import { config } from "./config";
import { removePathIfUnder } from "./paths";
import * as store from "./store";
import { cancelPipeline, runPipeline } from "./worker";

export type TaskRunner = (taskId: string) => Promise<void>;

interface QueueEntry {
  taskId: string;
  runner: TaskRunner;
}

const queue: QueueEntry[] = [];
const active = new Set<string>();
let running = 0;

export function enqueue(
  taskId: string,
  body?: Record<string, unknown>,
  runner: TaskRunner = runPipeline,
): { ok: boolean; position?: number; error?: string } {
  if (queue.length + running >= config.queueMaxSize) {
    return { ok: false, error: "Queue full" };
  }
  const position = queue.length + 1;
  queue.push({ taskId, runner });
  store.createTask(taskId, position, body);
  queueMicrotask(consume);
  return { ok: true, position };
}

function consume() {
  while (running < config.queueWorkers && queue.length > 0) {
    const { taskId, runner } = queue.shift()!;
    const t = store.getTask(taskId);
    if (!t || t.status !== 0) continue;
    t.queue_position = undefined; // now "running"
    running++;
    active.add(taskId);
    void runner(taskId)
      .catch((error) => {
        store.setTaskFailed(
          taskId,
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        active.delete(taskId);
        running--;
        consume();
      });
  }
}

export function cancel(taskId: string): boolean {
  const queuedIndex = queue.findIndex((entry) => entry.taskId === taskId);
  if (queuedIndex >= 0) {
    queue.splice(queuedIndex, 1);
    store.setTaskFailed(taskId, "Cancelled");
    void removePathIfUnder(join(config.tmpDir, taskId), config.tmpDir);
    return true;
  }
  if (active.has(taskId)) {
    cancelPipeline(taskId);
    store.setTaskFailed(taskId, "Cancelled");
    return true;
  }
  return false;
}

export function cancelActive(): string[] {
  const ids = [...active];
  for (const id of ids) cancel(id);
  return ids;
}

export function activeTaskIds(): string[] {
  return [...active];
}

export function queueSize() {
  return { queued: queue.length, running, maxSize: config.queueMaxSize };
}
