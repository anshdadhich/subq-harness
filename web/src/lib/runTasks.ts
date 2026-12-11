import type { SessionProjection } from "@harness/core/projection";
import type { TodoItem } from "@harness/protocol";

export function runTasks(projection: SessionProjection | undefined): TodoItem[] {
  if (!projection) return [];
  if (projection.todos.length > 0) return projection.todos;
  return projection.steps.map(
    (step): TodoItem => ({
      id: step.id,
      content: step.items.length > 0 ? `${step.title}: ${step.items.join(", ")}` : step.title,
      status:
        step.status === "running" ? "in_progress" : step.status === "error" ? "cancelled" : "completed",
    }),
  );
}

export function taskTone(status: TodoItem["status"]): "running" | "done" | "error" | "pending" {
  if (status === "in_progress") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "error";
  return "pending";
}

export function taskLabel(status: TodoItem["status"]): string {
  if (status === "in_progress") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  return "queued";
}
