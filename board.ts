// Pure board logic: the data model, id allocation, open/close, the text the
// agent sees, and the idle-time heuristics. No bb imports, so it is unit-testable
// and server.ts stays wiring only.
import { z } from "zod";

export const KINDS = ["question", "bug", "todo"] as const;
export type Kind = (typeof KINDS)[number];

/** Id prefix per kind: Q1, B1, T1. Numbers are monotonic per thread and kind. */
export const PREFIX: Record<Kind, string> = { question: "Q", bug: "B", todo: "T" };

export const itemSchema = z.object({
  id: z.string(),
  kind: z.enum(KINDS),
  /** Questions: a 1-4 word heading label, e.g. "Auth provider". */
  label: z.string().nullable().default(null),
  title: z.string(),
  detail: z.string().nullable(),
  /** Questions: the recommended answer. */
  recommendation: z.string().nullable(),
  /** Questions: other viable answers, each with its trade-off. */
  alternatives: z.array(z.string()),
  /** Questions: the agent cannot continue without the answer. */
  blocking: z.boolean(),
  /** Bugs: file:line or a command that shows it. */
  location: z.string().nullable(),
  /** Todos: a concrete estimate such as "~15 min". */
  estimate: z.string().nullable(),
  status: z.enum(["open", "done"]),
  /** How it was closed: the answer, the fix, or why it was dropped. */
  resolution: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Item = z.infer<typeof itemSchema>;

export const boardSchema = z.object({
  items: z.array(itemSchema),
  counters: z.object({ question: z.number(), bug: z.number(), todo: z.number() }),
  /** Last time the agent changed the board; the idle heuristics compare against it. */
  touchedAt: z.string().nullable(),
});
export type Board = z.infer<typeof boardSchema>;

export const emptyBoard = (): Board => ({
  items: [],
  counters: { question: 0, bug: 0, todo: 0 },
  touchedAt: null,
});

export const newItemSchema = z.object({
  kind: z.enum(KINDS),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("One line. A question ends with '?'. A bug names the symptom. A todo names the action."),
  label: z.string().trim().max(40).optional().describe("Questions: a 1-4 word heading, e.g. 'Auth provider'."),
  detail: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .describe("1-2 lines: what you were doing when it came up and what the answer changes."),
  recommendation: z.string().trim().max(300).optional().describe("Questions: your recommended answer and why."),
  alternatives: z
    .array(z.string().trim().min(1).max(300))
    .max(3)
    .optional()
    .describe("Questions: other viable answers, each with its trade-off on the same line."),
  blocking: z.boolean().optional().describe("Questions: true when you cannot continue without the answer."),
  location: z.string().trim().max(300).optional().describe("Bugs: file:line or the command that shows it."),
  estimate: z.string().trim().max(60).optional().describe("Todos: a concrete estimate, e.g. '~15 min'."),
});
export type NewItem = z.infer<typeof newItemSchema>;

export const closeSchema = z.object({
  id: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(z.string().regex(/^[QBT]\d+$/, "ids look like Q1, B2, T3")),
  resolution: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("Questions: the answer given. Bugs: the fix. Todos: what was done, or why it was dropped."),
});
export type Close = z.infer<typeof closeSchema>;

export function addItems(board: Board, additions: NewItem[], now: string): { board: Board; added: Item[] } {
  const counters = { ...board.counters };
  const added = additions.map((addition): Item => {
    counters[addition.kind] += 1;
    return {
      id: `${PREFIX[addition.kind]}${counters[addition.kind]}`,
      kind: addition.kind,
      label: addition.kind === "question" ? (addition.label ?? null) : null,
      title: addition.title,
      detail: addition.detail ?? null,
      recommendation: addition.kind === "question" ? (addition.recommendation ?? null) : null,
      alternatives: addition.kind === "question" ? (addition.alternatives ?? []) : [],
      blocking: addition.kind === "question" && addition.blocking === true,
      location: addition.kind === "bug" ? (addition.location ?? null) : null,
      estimate: addition.kind === "todo" ? (addition.estimate ?? null) : null,
      status: "open",
      resolution: null,
      createdAt: now,
      updatedAt: now,
    };
  });
  return { board: { items: [...board.items, ...added], counters, touchedAt: now }, added };
}

export function closeItems(
  board: Board,
  closes: Close[],
  now: string,
): { board: Board; closed: Item[]; missing: string[] } {
  const byId = new Map(closes.map((close) => [close.id, close]));
  const closed: Item[] = [];
  const items = board.items.map((item) => {
    const close = byId.get(item.id);
    if (close === undefined) return item;
    byId.delete(item.id);
    const next: Item = { ...item, status: "done", resolution: close.resolution, updatedAt: now };
    closed.push(next);
    return next;
  });
  return { board: { ...board, items, touchedAt: now }, closed, missing: [...byId.keys()] };
}

export function counts(board: Board) {
  const open = board.items.filter((item) => item.status === "open");
  return {
    questions: open.filter((item) => item.kind === "question").length,
    blocking: open.filter((item) => item.blocking).length,
    bugs: open.filter((item) => item.kind === "bug").length,
    todos: open.filter((item) => item.kind === "todo").length,
  };
}

export function formatItem(item: Item): string {
  const mark = item.status === "done" ? "done" : item.blocking ? "open, blocking" : "open";
  const extra = item.recommendation ?? item.location ?? item.estimate;
  const tail = item.status === "done" ? ` → ${item.resolution}` : extra === null ? "" : ` · ${extra}`;
  return `${item.id} [${mark}] ${item.title}${tail}`;
}

/** One line per open item, then the most recent closed ones — bounded for tool output. */
export function formatBoard(board: Board, includeDone: boolean): string {
  const open = board.items.filter((item) => item.status === "open");
  const done = board.items.filter((item) => item.status === "done").slice(-20);
  const lines = open.map(formatItem);
  if (includeDone) lines.push(...done.map(formatItem));
  if (lines.length === 0) return "The board is empty.";
  return lines.join("\n");
}

/** Lines of prose outside code fences and quotes, where the heuristics look. */
function proseLines(text: string): string[] {
  let fenced = false;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && !/^\s*>/.test(line)) lines.push(line);
  }
  return lines;
}

const QUESTION = /\?\s*\**\s*$/;
const BUG_OR_TODO = /\b(bug|broken|regression|todo|follow[- ]?up|deferred|out of scope|separately)\b/i;
const DONE = /\b(fixed|done|completed|resolved|implemented|shipped|finished)\b/i;
/** A reply that only mentions board ids it just handled is not a miss. */
const BOARD_ID = /\b[QBT]\d+\b/;

export type Miss = { unboarded: boolean; unclosed: boolean };

/**
 * Did the last reply raise or finish something the board did not record?
 * Deliberately conservative: a false nudge costs a turn, a missed one only
 * costs a stale panel.
 */
export function detectMiss(lastAssistantText: string, board: Board, touchedThisTurn: boolean): Miss {
  if (touchedThisTurn) return { unboarded: false, unclosed: false };
  const lines = proseLines(lastAssistantText).filter((line) => !BOARD_ID.test(line));
  const raises = lines.some((line) => QUESTION.test(line) || BUG_OR_TODO.test(line));
  const hasOpen = board.items.some((item) => item.status === "open" && item.kind !== "question");
  const finishes = hasOpen && lines.some((line) => DONE.test(line));
  return { unboarded: raises, unclosed: finishes };
}

export function nudgeText(miss: Miss): string {
  const asks: string[] = [];
  if (miss.unboarded) {
    asks.push(
      "Your last reply asked a question or mentioned a bug or deferred work, but nothing was added to the side board. Add each one with `board_add`.",
    );
  }
  if (miss.unclosed) {
    asks.push("Your last reply finished work that is still open on the board. Close it with `board_close`.");
  }
  asks.push(
    "If nothing needs recording, reply only `board: nothing to record`. Do not repeat your previous answer.",
  );
  return `[side-board] ${asks.join(" ")}`;
}

// ── Panel rendering ──────────────────────────────────────────────────────────
// Two panel styles read the same view model: Tabs (app.tsx, structured React)
// and Markdown (renderMarkdown below). Both share the order and the status
// words, so switching styles never changes what an item says.

export type KindView = {
  /** Open items: blocking first, then newest first. */
  open: Item[];
  /** Closed items, newest first. */
  closed: Item[];
  openCount: number;
  /** Open blocking questions. */
  blocking: number;
};
export type ViewModel = Record<Kind, KindView>;

export function viewModel(board: Board): ViewModel {
  const view = (kind: Kind): KindView => {
    const newestFirst = board.items.filter((item) => item.kind === kind).reverse();
    const openNewest = newestFirst.filter((item) => item.status === "open");
    const open = [...openNewest.filter((item) => item.blocking), ...openNewest.filter((item) => !item.blocking)];
    return {
      open,
      closed: newestFirst.filter((item) => item.status === "done"),
      openCount: open.length,
      blocking: open.filter((item) => item.blocking).length,
    };
  };
  return { question: view("question"), todo: view("todo"), bug: view("bug") };
}

/** The status word shown at the end of an item's header line. */
export function statusWord(item: Item): string {
  if (item.kind === "question") return item.status === "done" ? "Answered" : item.blocking ? "Blocking" : "Open";
  if (item.kind === "todo") return item.status === "done" ? "Done" : (item.estimate ?? "Open");
  return item.status === "done" ? "Fixed" : "Open";
}

/** The heading text: a question's label (or its title without one), otherwise the title. */
export function headingText(item: Item): string {
  return item.label ?? item.title;
}

/** Agent text goes into Markdown; keep it from opening raw HTML. */
function inline(text: string): string {
  return text.replace(/</g, "&lt;").replace(/\n+/g, " ");
}

function plural(count: number, word: string): string {
  return `\`${count} ${word}${count === 1 ? "" : "s"}\``;
}

/**
 * Inline text that starts a paragraph: also keep it from opening a block (a
 * heading, quote, list, thematic break or fence). Inline syntax such as a
 * `code span` at the start is left alone.
 */
function paragraph(text: string): string {
  const safe = inline(text);
  const block =
    /^\s{0,3}(#{1,6}(\s|$)|>|[-+*](\s|$)|\d{1,9}[.)](\s|$)|`{3,}|~{3,})/.test(safe) ||
    /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(safe);
  if (!block) return safe;
  // Escape the marker's last character: "\#", "\>", "\-", "1\.", "\```".
  return safe.replace(/^(\s*\d*)(\S)/, "$1\\$2");
}

export type MarkdownOptions = {
  /** Status markers (⬜ 🔒 ✅ 🟢 🔴 ☑) in headings and lists. ☐ for open todos stays either way. */
  emoji: boolean;
};

function questionBlock(item: Item, emoji: boolean): string {
  const marker = emoji ? (item.blocking ? "⬜🔒 " : "⬜ ") : "";
  const status = item.blocking ? "blocking" : "open";
  const lines = [`### ${marker}${item.id} · ${inline(headingText(item))} · \`${status}\``, ""];
  if (item.label !== null) lines.push(paragraph(item.title), "");
  if (item.detail !== null) {
    lines.push("<details><summary>Why this came up</summary>", "", inline(item.detail), "", "</details>", "");
  }
  const bullets: string[] = [];
  if (item.recommendation !== null) bullets.push(`- ${emoji ? "🟢 " : ""}**Recommend:** ${inline(item.recommendation)}`);
  for (const alternative of item.alternatives) bullets.push(`- Alt: ${inline(alternative)}`);
  if (bullets.length > 0) lines.push(...bullets, "");
  return lines.join("\n");
}

function todoLine(item: Item): string {
  const estimate = item.estimate === null ? "" : ` · ${inline(item.estimate)}`;
  return `- ☐ **${item.id}** ${inline(item.title)}${estimate}`;
}

function bugLine(item: Item, emoji: boolean): string {
  const where = item.location === null ? "" : ` · \`${item.location.replace(/`/g, "")}\``;
  return `- ${emoji ? "🔴 " : ""}**${item.id}** ${inline(item.title)}${where}`;
}

const CLOSED_MARKER: Record<Kind, string> = { question: "✅", todo: "☑", bug: "🟢" };

function closedLine(item: Item, emoji: boolean): string {
  const marker = emoji ? `${CLOSED_MARKER[item.kind]} ` : "";
  const resolution = item.resolution?.trim() ?? "";
  const tail = resolution === "" ? "" : ` → ${inline(resolution)}`;
  return `- ${marker}~~**${item.id}** ${inline(headingText(item))}~~${tail}`;
}

/** `updated` is a display time chosen by the caller (the panel's locale). */
export function renderMarkdown(
  board: Board,
  updated: string | null,
  options: MarkdownOptions = { emoji: true },
): string {
  const { emoji } = options;
  const view = viewModel(board);
  const header: string[] = [];
  if (view.question.openCount > 0) header.push(plural(view.question.openCount, "question"));
  if (view.bug.openCount > 0) header.push(plural(view.bug.openCount, "bug"));
  if (view.todo.openCount > 0) header.push(plural(view.todo.openCount, "todo"));
  if (header.length === 0) header.push("`nothing open`");
  if (updated !== null) header.push(`updated ${updated}`);
  const out = [header.join(" · "), ""];

  if (view.question.open.length > 0) {
    out.push("## Questions", "");
    view.question.open.forEach((item, index) => {
      if (index > 0) out.push("---", "");
      out.push(questionBlock(item, emoji));
    });
  }
  if (view.todo.open.length > 0) out.push("## Todos", "", ...view.todo.open.map(todoLine), "");
  if (view.bug.open.length > 0) out.push("## Bugs", "", ...view.bug.open.map((item) => bugLine(item, emoji)), "");

  const closed = [...view.question.closed, ...view.todo.closed, ...view.bug.closed];
  if (closed.length > 0) {
    out.push(`## ${emoji ? "✅ " : ""}Closed (${closed.length})`, "", ...closed.map((item) => closedLine(item, emoji)), "");
  }
  return out.join("\n").trimEnd() + "\n";
}
