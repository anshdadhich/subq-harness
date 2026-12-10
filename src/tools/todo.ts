import { z } from "zod";
import type { TodoStore } from "../core/contracts.js";
import type { TodoItem } from "../core/events.js";
import { newId } from "../core/ids.js";
import type { Session } from "../core/session.js";
import { defineTool } from "./types.js";

const MAX_TODOS = 100;
const SUMMARY_LINES = 20;

const STATUS_MARKS: Record<TodoItem["status"], string> = {
  pending: "[ ]",
  in_progress: "[~]",
  completed: "[x]",
  cancelled: "[-]",
};

const PRIORITIES = new Set<TodoItem["priority"]>(["low", "medium", "high"]);

export interface TodoStoreOptions {
  allowMultipleInProgress?: boolean;
}

export class TodoStoreImpl implements TodoStore {
  private readonly allowMultipleInProgress: boolean;
  private readonly lists = new Map<string, TodoItem[]>();
  private readonly seqs = new Map<string, number>();

  constructor(options: TodoStoreOptions = {}) {
    this.allowMultipleInProgress = options.allowMultipleInProgress ?? false;
  }

  get(session: Session): TodoItem[] {
    const last = session.last("todo/update");
    const lastSeq = last?.seq ?? 0;
    const cached = this.lists.get(session.id);
    if (cached && this.seqs.get(session.id) === lastSeq) return copyTodos(cached);
    const seeded = last ? copyTodos(last.data.todos) : [];
    this.lists.set(session.id, seeded);
    this.seqs.set(session.id, lastSeq);
    return copyTodos(seeded);
  }

  set(session: Session, todos: TodoItem[]): TodoItem[] {
    const normalized = normalizeTodos(todos, this.allowMultipleInProgress);
    this.lists.set(session.id, normalized);
    const event = session.append("todo/update", { todos: copyTodos(normalized) });
    this.seqs.set(session.id, event.seq);
    return copyTodos(normalized);
  }
}

export const todoWriteTool = defineTool({
  name: "todo_write",
  description:
    "Create or replace the session todo list. Always pass the complete list: keep at most one task in progress, mark finished tasks completed, and drop tasks that no longer matter.",
  schema: z.object({
    todos: z
      .array(
        z.object({
          content: z.string().min(1).describe("Short, action-oriented task description"),
          status: z.enum(["pending", "in_progress", "completed", "cancelled"]).describe("Current state of the task"),
          priority: z.enum(["low", "medium", "high"]).optional().describe("Optional priority"),
        }),
      )
      .max(MAX_TODOS)
      .describe("The complete updated todo list"),
  }),
  execute: async (input, ctx) => {
    const existing = ctx.services.todos.get(ctx.session);
    const reusable = new Map<string, string[]>();
    for (const todo of existing) {
      const ids = reusable.get(todo.content) ?? [];
      ids.push(todo.id);
      reusable.set(todo.content, ids);
    }
    const items: TodoItem[] = input.todos.map((entry) => {
      const content = entry.content.trim();
      const id = reusable.get(content)?.shift() ?? newId("todo");
      return { id, content, status: entry.status, ...(entry.priority ? { priority: entry.priority } : {}) };
    });
    const saved = ctx.services.todos.set(ctx.session, items);
    return { output: formatTodos(saved), todos: saved };
  },
});

function normalizeTodos(todos: readonly TodoItem[], allowMultipleInProgress: boolean): TodoItem[] {
  const out: TodoItem[] = [];
  const ids = new Set<string>();
  let inProgress = 0;
  for (const todo of todos) {
    if (out.length >= MAX_TODOS) break;
    const content = typeof todo.content === "string" ? todo.content.trim() : "";
    if (!content) continue;
    let status: TodoItem["status"] = STATUS_MARKS[todo.status] ? todo.status : "pending";
    if (status === "in_progress") {
      if (inProgress > 0 && !allowMultipleInProgress) status = "pending";
      else inProgress++;
    }
    let id = typeof todo.id === "string" && todo.id.trim() ? todo.id.trim() : newId("todo");
    while (ids.has(id)) id = newId("todo");
    ids.add(id);
    const priority = todo.priority && PRIORITIES.has(todo.priority) ? todo.priority : undefined;
    out.push({ id, content, status, ...(priority ? { priority } : {}) });
  }
  return out;
}

function formatTodos(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return "Todo list cleared.";
  const counts: Record<TodoItem["status"], number> = { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
  for (const todo of todos) counts[todo.status] = (counts[todo.status] ?? 0) + 1;
  const parts = [
    counts.in_progress > 0 ? `${counts.in_progress} in progress` : "",
    counts.pending > 0 ? `${counts.pending} pending` : "",
    counts.completed > 0 ? `${counts.completed} completed` : "",
    counts.cancelled > 0 ? `${counts.cancelled} cancelled` : "",
  ].filter(Boolean);
  const lines = todos
    .slice(0, SUMMARY_LINES)
    .map((todo) => `${STATUS_MARKS[todo.status]} ${todo.priority ? `(${todo.priority}) ` : ""}${todo.content}`);
  if (todos.length > SUMMARY_LINES) lines.push(`… ${todos.length - SUMMARY_LINES} more`);
  return `${todos.length} todos (${parts.join(", ")}):\n${lines.join("\n")}`;
}

function copyTodos(todos: readonly TodoItem[]): TodoItem[] {
  return todos.map((todo) => ({ ...todo }));
}
