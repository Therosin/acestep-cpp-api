import { describe, expect, test } from "bun:test";
import {
  createTask,
  getTask,
  setTaskFailed,
  setTaskResult,
} from "../src/store";

describe("task terminal state", () => {
  test("a cancelled task cannot be overwritten by a late success", () => {
    const task = createTask(`cancel-${crypto.randomUUID()}`, {});
    expect(setTaskFailed(task.task_id, "Cancelled")).toBe(true);
    expect(setTaskResult(task.task_id, JSON.stringify([{ file: "late" }]))).toBe(false);
    expect(getTask(task.task_id)?.status).toBe(2);
    expect(getTask(task.task_id)?.error).toBe("Cancelled");
  });

  test("a completed task cannot be overwritten by a late failure", () => {
    const task = createTask(`complete-${crypto.randomUUID()}`, {});
    expect(setTaskResult(task.task_id, "[]")).toBe(true);
    expect(setTaskFailed(task.task_id, "late failure")).toBe(false);
    expect(getTask(task.task_id)?.status).toBe(1);
    expect(getTask(task.task_id)?.result).toBe("[]");
  });
});
