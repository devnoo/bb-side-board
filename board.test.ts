import { describe, expect, it } from "vitest";
import {
  addItems,
  closeItems,
  closeSchema,
  detectMiss,
  emptyBoard,
  formatBoard,
  renderMarkdown,
  statusWord,
  viewModel,
} from "./board";
import type { Board, Close } from "./board";

const NOW = "2026-10-26T12:00:00.000Z";

describe("addItems", () => {
  it("numbers ids per kind, monotonically", () => {
    const first = addItems(
      emptyBoard(),
      [
        { kind: "question", title: "Clerk or Lucia?", recommendation: "Clerk" },
        { kind: "bug", title: "500 on second click", location: "src/cb.ts:31" },
        { kind: "question", title: "Postgres or SQLite?" },
      ],
      NOW,
    );
    expect(first.added.map((item) => item.id)).toEqual(["Q1", "B1", "Q2"]);
    const second = addItems(first.board, [{ kind: "question", title: "Again?" }], NOW);
    expect(second.added[0]?.id).toBe("Q3");
  });

  it("keeps only the fields that belong to the kind", () => {
    const { added } = addItems(
      emptyBoard(),
      [{ kind: "todo", title: "Backfill", recommendation: "x", blocking: true, estimate: "~10 min" }],
      NOW,
    );
    expect(added[0]).toMatchObject({ recommendation: null, blocking: false, estimate: "~10 min" });
  });
});

describe("closeItems", () => {
  it("closes known ids and reports unknown ones", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "bug", title: "Broken" }], NOW);
    const result = closeItems(
      board,
      [closeSchema.parse({ id: "b1", resolution: "fixed in x.ts" }), closeSchema.parse({ id: "T9", resolution: "-" })],
      NOW,
    );
    expect(result.closed.map((item) => item.id)).toEqual(["B1"]);
    expect(result.missing).toEqual(["T9"]);
    expect(formatBoard(result.board, true)).toBe("B1 [done] Broken → fixed in x.ts");
  });
});

describe("detectMiss", () => {
  const withTodo = addItems(emptyBoard(), [{ kind: "todo", title: "Write docs" }], NOW).board;

  it("flags a question that never reached the board", () => {
    expect(detectMiss("Should I use Clerk or Lucia?", emptyBoard(), false).unboarded).toBe(true);
  });

  it("ignores replies that already reference board ids", () => {
    expect(detectMiss("Q1 · Clerk or Lucia?", emptyBoard(), false).unboarded).toBe(false);
  });

  it("ignores questions inside code blocks and quotes", () => {
    const text = "Done reading.\n```ts\nconst a = b ? c : d?\n```\n> was it ok?";
    expect(detectMiss(text, emptyBoard(), false).unboarded).toBe(false);
  });

  it("flags finished work while board items stay open", () => {
    expect(detectMiss("The docs are written and done.", withTodo, false).unclosed).toBe(true);
    expect(detectMiss("The docs are written and done.", emptyBoard(), false).unclosed).toBe(false);
  });

  it("stays quiet when the board was touched this turn", () => {
    expect(detectMiss("Clerk or Lucia?", withTodo, true)).toEqual({ unboarded: false, unclosed: false });
  });
});

const close = (id: string, resolution: string): Close => closeSchema.parse({ id, resolution });

/** The handoff's sample board. */
function sampleBoard(): Board {
  let { board } = addItems(
    emptyBoard(),
    [
      { kind: "question", label: "Steam depot layout", title: "One depot or one per OS?" },
      { kind: "question", label: "Quality-level check design", title: "Keep the YAML parser?" },
      { kind: "todo", title: "Screen-level test for a failed Keep write", estimate: "~45 min" },
      { kind: "bug", title: "Resolution dropdown lists duplicate 1920×1080 entries", location: "SettingsMenu.cs:142" },
      { kind: "bug", title: "Fullscreen toggle ignored on macOS" },
      { kind: "todo", title: "Add a Linux runner to the release matrix", estimate: "~20 min" },
      {
        kind: "question",
        label: "Settings migration",
        title: "Migrate existing PlayerPrefs keys on first launch?",
        recommendation: "Migrate once, then delete the old keys",
        alternatives: ["Reset to defaults: simpler, but players lose settings"],
      },
      { kind: "todo", title: "Remove the hand-written YAML parser" },
      {
        kind: "question",
        label: "Test harness",
        title: "Build a display-trial harness now, or defer the failed-Keep test?",
        detail: "The fix is ready, but covering it needs a screen-level test…",
        recommendation: "Defer it to T1 and ship the fix",
        alternatives: ["Build the harness now, ~45 min, unblocks F2 coverage"],
        blocking: true,
      },
    ],
    NOW,
  );
  board = closeItems(
    board,
    [
      close("Q1", "One depot per OS"),
      close("Q2", "Replace the YAML parser with an EditMode test over QualitySettings.names"),
      close("B2", "Fixed in 3e1a9c0"),
      close("T3", "Removed"),
    ],
    NOW,
  ).board;
  return board;
}

const SAMPLE_MARKDOWN = `\`2 questions\` · \`1 bug\` · \`2 todos\` · updated 2:41 PM

## Questions

### Q4 · Test harness · \`blocking\`

Build a display-trial harness now, or defer the failed-Keep test?

<details><summary>Why this came up</summary>

The fix is ready, but covering it needs a screen-level test…

</details>

- **Recommend:** Defer it to T1 and ship the fix
- Alt: Build the harness now, ~45 min, unblocks F2 coverage

---

### Q3 · Settings migration · \`open\`

Migrate existing PlayerPrefs keys on first launch?

- **Recommend:** Migrate once, then delete the old keys
- Alt: Reset to defaults: simpler, but players lose settings

## Todos

- ☐ **T2** Add a Linux runner to the release matrix · ~20 min
- ☐ **T1** Screen-level test for a failed Keep write · ~45 min

## Bugs

- **B1** Resolution dropdown lists duplicate 1920×1080 entries · \`SettingsMenu.cs:142\`

## Closed (4)

- ~~**Q2** Quality-level check design~~ → Replace the YAML parser with an EditMode test over QualitySettings.names
- ~~**Q1** Steam depot layout~~ → One depot per OS
- ~~**T3** Remove the hand-written YAML parser~~ → Removed
- ~~**B2** Fullscreen toggle ignored on macOS~~ → Fixed in 3e1a9c0
`;

describe("renderMarkdown", () => {
  it("renders the handoff sample without emoji", () => {
    expect(renderMarkdown(sampleBoard(), "2:41 PM", { emoji: false })).toBe(SAMPLE_MARKDOWN);
  });

  it("adds status markers with emoji on, the default", () => {
    const md = renderMarkdown(sampleBoard(), null);
    expect(md.startsWith("`2 questions` · `1 bug` · `2 todos`\n")).toBe(true);
    expect(md).toContain("### ⬜🔒 Q4 · Test harness · `blocking`");
    expect(md).toContain("### ⬜ Q3 · Settings migration · `open`");
    expect(md).toContain("- 🟢 **Recommend:** Defer it to T1");
    expect(md).toContain("- 🔴 **B1** Resolution dropdown");
    expect(md).toContain("- ☐ **T2** Add a Linux runner");
    expect(md).toContain("## ✅ Closed (4)");
    expect(md).toContain("- ✅ ~~**Q1** Steam depot layout~~ → One depot per OS");
    expect(md).toContain("- ☑ ~~**T3** Remove the hand-written YAML parser~~ → Removed");
    expect(md).toContain("- 🟢 ~~**B2** Fullscreen toggle ignored on macOS~~ → Fixed in 3e1a9c0");
  });

  it("never fetches images and has one heading per question", () => {
    const md = renderMarkdown(sampleBoard(), null, { emoji: false });
    expect(md).not.toContain("shields.io");
    expect(md).not.toMatch(/[⬜✅🔒🟢🔴]/u);
    expect(md).not.toContain("<details open");
    expect(md.match(/^### Q4/gm)).toHaveLength(1);
  });

  it("uses the title as the heading when a question has no label, without repeating it", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "question", title: "Postgres or SQLite?" }], NOW);
    const md = renderMarkdown(board, null, { emoji: false });
    expect(md).toBe("`1 question`\n\n## Questions\n\n### Q1 · Postgres or SQLite? · `open`\n");
  });

  it("leaves out empty sections and says when nothing is open", () => {
    let { board } = addItems(emptyBoard(), [{ kind: "todo", title: "Docs" }], NOW);
    board = closeItems(board, [close("T1", "Written")], NOW).board;
    expect(renderMarkdown(board, null, { emoji: false })).toBe(
      "`nothing open`\n\n## Closed (1)\n\n- ~~**T1** Docs~~ → Written\n",
    );
  });

  it("keeps a labeled question's title a plain paragraph", () => {
    const { board } = addItems(
      emptyBoard(),
      [
        { kind: "question", label: "Protocol", title: "# Which protocol should we use?" },
        { kind: "question", label: "Order", title: "1. First or second?" },
        { kind: "question", label: "Quote", title: "> quoted?" },
        { kind: "question", label: "Config", title: "`settings.json` or `config.toml`?" },
        { kind: "question", label: "Fence", title: "``` fenced?" },
      ],
      NOW,
    );
    const md = renderMarkdown(board, null, { emoji: false });
    expect(md).toContain("\n\\# Which protocol should we use?\n");
    expect(md).toContain("\n1\\. First or second?\n");
    expect(md).toContain("\n\\> quoted?\n");
    expect(md).toContain("\n`settings.json` or `config.toml`?\n");
    expect(md).toContain("\n\\``` fenced?\n");
  });

  it("keeps agent text from opening raw HTML", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "bug", title: "<script>x</script>" }], NOW);
    expect(renderMarkdown(board, null)).not.toContain("<script>");
  });
});

describe("viewModel", () => {
  it("orders open items blocking first, then newest first, and closed items newest first", () => {
    const view = viewModel(sampleBoard());
    expect(view.question.open.map((item) => item.id)).toEqual(["Q4", "Q3"]);
    expect(view.question.closed.map((item) => item.id)).toEqual(["Q2", "Q1"]);
    expect(view.todo.open.map((item) => item.id)).toEqual(["T2", "T1"]);
    expect(view.bug.open.map((item) => item.id)).toEqual(["B1"]);
    expect(view.question).toMatchObject({ openCount: 2, blocking: 1 });

    const { board } = addItems(
      emptyBoard(),
      [
        { kind: "question", title: "a?", blocking: true },
        { kind: "question", title: "b?" },
        { kind: "question", title: "c?" },
      ],
      NOW,
    );
    expect(viewModel(board).question.open.map((item) => item.id)).toEqual(["Q1", "Q3", "Q2"]);
  });

  it("names statuses per kind", () => {
    const view = viewModel(sampleBoard());
    const words = [...view.question.open, ...view.question.closed, ...view.todo.open, ...view.todo.closed]
      .concat(view.bug.open, view.bug.closed)
      .map((item) => `${item.id}:${statusWord(item)}`);
    expect(words).toEqual([
      "Q4:Blocking",
      "Q3:Open",
      "Q2:Answered",
      "Q1:Answered",
      "T2:~20 min",
      "T1:~45 min",
      "T3:Done",
      "B1:Open",
      "B2:Fixed",
    ]);
  });
});
