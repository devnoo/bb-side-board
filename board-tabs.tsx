// The Tabs panel style: one tab per kind, a status filter, inbox-style rows,
// and answer buttons that fill this thread's message box (never send it).
// Agent text renders as React text nodes only, never as HTML.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { experimental_copyToClipboard, useComposers } from "@get-bb/plugin-sdk/app";
import { headingText, statusWord, viewModel } from "./board";
import type { Board, Item, Kind, KindView, ViewModel } from "./board";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type Filter = "open" | "blocking" | "closed" | "all";
/** One kind, or every kind at once. */
type Tab = Kind | "all";

const KIND_ORDER: Kind[] = ["question", "todo", "bug"];

const TABS: { kind: Tab; label: string; noun: string }[] = [
  { kind: "question", label: "Questions", noun: "questions" },
  { kind: "todo", label: "Todos", noun: "todos" },
  { kind: "bug", label: "Bugs", noun: "bugs" },
  { kind: "all", label: "All", noun: "items" },
];

const FILTERS: { id: Filter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "blocking", label: "Blocking" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];

const SUCCESS = "text-emerald-600 dark:text-emerald-400";
const COPIED_MS = 3000;
const NARROW_PX = 320;

/** Click-to-answer: insert into this thread's composer, or copy when none is on screen. */
function useAnswer(threadId: string) {
  const composers = useComposers();
  const composer = composers.find((handle) => handle.scope.kind === "thread" && handle.scope.threadId === threadId);
  /** Feedback when there is no composer: copied, or the text to type when copying failed. */
  const [notice, setNotice] = useState<{ copied: true } | { copied: false; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const clickRef = useRef(0);
  const answer = useCallback(
    async (text: string) => {
      const click = ++clickRef.current;
      clearTimeout(timer.current);
      setNotice(null);
      if (composer !== undefined) {
        try {
          composer.insert(text, { at: "end", block: true });
          composer.focus();
          return;
        } catch {
          // The composer went away between render and click: fall back to copying.
        }
      }
      const copied = await experimental_copyToClipboard({ text }).catch(() => false);
      if (click !== clickRef.current) return; // A newer click owns the footer.
      if (copied) {
        setNotice({ copied: true });
        timer.current = setTimeout(() => setNotice(null), COPIED_MS);
      } else {
        // Stays until the next answer click: the user needs time to select it.
        setNotice({ copied: false, text });
      }
    },
    [composer],
  );
  return { answer, notice };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? null));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function defaultTab(board: Board): Tab {
  const view = viewModel(board);
  return KIND_ORDER.find((kind) => view[kind].openCount > 0) ?? "question";
}

/** The kind view for one tab; the All tab joins every kind in question, todo, bug order. */
function tabView(view: ViewModel, tab: Tab): KindView {
  if (tab !== "all") return view[tab];
  const open = KIND_ORDER.flatMap((kind) => view[kind].open);
  return {
    open,
    closed: KIND_ORDER.flatMap((kind) => view[kind].closed),
    openCount: open.length,
    blocking: view.question.blocking,
  };
}

/** Blocking only applies where questions are listed. */
const hasQuestions = (tab: Tab) => tab === "question" || tab === "all";

/**
 * The item whose arrival made the badge auto-open the panel, per thread. The
 * panel mounts after the open, so it starts on that item's tab. Keyed by
 * thread so split views stay separate; consumed by the next mount.
 */
const pendingFocus = new Map<string, string>();

export function requestFocus(threadId: string, itemId: string) {
  pendingFocus.set(threadId, itemId);
}

function takeFocus(threadId: string): string | null {
  const itemId = pendingFocus.get(threadId) ?? null;
  pendingFocus.delete(threadId);
  return itemId;
}

export function BoardTabs({ board, threadId, updated }: { board: Board; threadId: string; updated: string | null }) {
  const ids = useId();
  const tabId = (kind: Tab) => `${ids}-tab-${kind}`;
  const listId = `${ids}-list`;
  const view = useMemo(() => viewModel(board), [board]);
  const [tab, setTab] = useState<Tab>(() => {
    const focusId = takeFocus(threadId);
    return board.items.find((item) => item.id === focusId && item.status === "open")?.kind ?? defaultTab(board);
  });
  const [filter, setFilter] = useState<Filter>("all");
  const { answer, notice } = useAnswer(threadId);
  const { ref: rootRef, width } = useWidth<HTMLDivElement>();
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  const selectTab = useCallback((kind: Tab) => {
    setTab(kind);
    if (!hasQuestions(kind)) setFilter((current) => (current === "blocking" ? "open" : current));
  }, []);

  // A new item from the agent: show its tab (All already shows it), with a filter it passes.
  const newest = board.items.at(-1) ?? null;
  const seenRef = useRef(newest?.id ?? null);
  useEffect(() => {
    if (newest === null || newest.id === seenRef.current) return;
    seenRef.current = newest.id;
    // Already open, so this panel shows the item; a later mount should not.
    pendingFocus.delete(threadId);
    setTab((current) => (current === "all" ? current : newest.kind));
    setFilter((current) =>
      current === "all" || current === "open" || (current === "blocking" && newest.blocking) ? current : "open",
    );
  }, [newest, threadId]);

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((entry) => entry.kind === tab);
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % TABS.length
        : event.key === "ArrowLeft"
          ? (index - 1 + TABS.length) % TABS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? TABS.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const kind = TABS[next]!.kind;
    selectTab(kind);
    tabRefs.current[kind]?.focus();
  };

  const current = tabView(view, tab);
  const noun = TABS.find((entry) => entry.kind === tab)!.noun;
  const open = filter === "blocking" ? current.open.filter((item) => item.blocking) : current.open;
  const showOpen = filter !== "closed";
  const showClosed = filter === "closed" || filter === "all";
  const empty = (showOpen ? open.length : 0) + (showClosed ? current.closed.length : 0) === 0;
  const emptyText = `No ${filter === "all" ? "" : `${filter} `}${noun}.`;
  const filters = FILTERS.filter((entry) => entry.id !== "blocking" || hasQuestions(tab));
  const showHint = hasQuestions(tab) && view.question.openCount > 0;

  return (
    <div ref={rootRef} className="flex h-full min-h-0 min-w-0 flex-col text-foreground">
      <div className="flex h-10 shrink-0 items-stretch border-b border-border px-2">
        <div role="tablist" aria-label="Side board kinds" className="flex items-stretch" onKeyDown={onTabKey}>
          {TABS.map((entry) => {
            const selected = entry.kind === tab;
            const count = tabView(view, entry.kind).openCount;
            const blocking = hasQuestions(entry.kind) && view.question.blocking > 0;
            return (
              <button
                key={entry.kind}
                ref={(element) => {
                  tabRefs.current[entry.kind] = element;
                }}
                type="button"
                role="tab"
                id={tabId(entry.kind)}
                aria-selected={selected}
                aria-controls={listId}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(entry.kind)}
                className={cn(
                  "-mb-px flex items-center gap-1.5 border-b-2 px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "border-foreground font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {entry.label}
                {count > 0 ? (
                  <span
                    className={cn(
                      "rounded bg-muted px-1.5 font-mono text-[11px] leading-4 tabular-nums",
                      blocking ? "bg-destructive/15 text-destructive" : "text-muted-foreground",
                    )}
                    aria-label={blocking ? `${count} open, ${view.question.blocking} blocking` : `${count} open`}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        {updated !== null && (width === null || width >= NARROW_PX) ? (
          <span className="ml-auto self-center pl-2 text-[11px] whitespace-nowrap text-muted-foreground">
            updated {updated}
          </span>
        ) : null}
      </div>

      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border px-4 text-xs">
        <span className="text-muted-foreground">Show</span>
        {filters.map((entry) => {
          const pressed = entry.id === filter;
          return (
            <button
              key={entry.id}
              type="button"
              aria-pressed={pressed}
              onClick={() => setFilter(entry.id)}
              className={cn(
                "rounded-sm underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                pressed ? "font-medium text-foreground underline" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
            </button>
          );
        })}
      </div>

      <div
        id={listId}
        role="tabpanel"
        aria-labelledby={tabId(tab)}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {empty ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          <>
            {showOpen ? open.map((item) => <Row key={item.id} item={item} onAnswer={answer} />) : null}
            {filter === "all" && current.closed.length > 0 ? (
              <div className="border-b border-border px-4 pt-4 pb-1.5 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                Closed
              </div>
            ) : null}
            {showClosed ? current.closed.map((item) => <Row key={item.id} item={item} onAnswer={answer} />) : null}
          </>
        )}
      </div>

      {notice !== null || showHint ? (
        <p
          role={notice !== null ? "status" : undefined}
          className="shrink-0 border-t border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground"
        >
          {notice?.copied === true ? (
            "Copied — paste it in chat"
          ) : notice?.copied === false ? (
            <>
              Couldn't copy. Type it in chat: <span className="font-mono text-foreground select-all">{notice.text}</span>
            </>
          ) : (
            <>
              Click an answer to add it to the message box, or type <code>go</code> to take every recommendation.
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

function Status({ item }: { item: Item }) {
  const word = statusWord(item);
  if (item.status === "done") {
    return (
      <span className={cn("flex shrink-0 items-center gap-1 whitespace-nowrap", SUCCESS)}>
        <Icon name="Check" className="size-3" />
        {word}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex items-center gap-1.5",
        // A todo's estimate is free text: let a long one wrap instead of pushing the title out.
        item.kind === "todo" && item.estimate !== null
          ? "max-w-[45%] min-w-0 text-right break-words"
          : "shrink-0 whitespace-nowrap",
        item.blocking ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-[7px] shrink-0 rounded-full",
          item.blocking ? "bg-destructive" : item.kind === "question" ? "bg-amber-500" : "bg-muted-foreground/60",
        )}
      />
      {word}
    </span>
  );
}

function Row({ item, onAnswer }: { item: Item; onAnswer: (text: string) => void }) {
  const done = item.status === "done";
  const isQuestion = item.kind === "question";
  // Questions put the title on its own line; the header holds the label only when there is one.
  const heading = isQuestion ? item.label : headingText(item);
  return (
    <div className="border-b border-border px-4 py-3.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="shrink-0 font-mono text-muted-foreground">{item.id}</span>
        <span
          className={cn(
            "min-w-0 flex-1 break-words",
            isQuestion ? "font-medium" : done ? "text-muted-foreground line-through" : "font-medium",
          )}
        >
          {heading}
        </span>
        <Status item={item} />
      </div>

      {isQuestion ? (
        <p className={cn("mt-1.5 text-sm break-words", done ? "text-muted-foreground" : "font-medium")}>
          {item.title}
        </p>
      ) : null}

      {item.kind === "bug" && item.location !== null ? (
        <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">{item.location}</p>
      ) : null}

      {!done && isQuestion && item.detail !== null ? <Detail text={item.detail} /> : null}

      {done && item.resolution !== null && item.resolution.trim() !== "" ? (
        <p className={cn("mt-1.5 text-[12.5px] break-words", SUCCESS)}>→ {item.resolution}</p>
      ) : null}

      {!done && isQuestion && (item.recommendation !== null || item.alternatives.length > 0) ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {[item.recommendation, ...item.alternatives].map((text, index) =>
            text === null ? null : (
              <Button
                key={index}
                type="button"
                size="sm"
                variant={index === 0 ? "default" : "outline"}
                onClick={() => onAnswer(`${item.id} ${text}`)}
                aria-label={`Answer ${item.id}: ${text}`}
                className="h-auto min-h-8 max-w-full justify-start py-1.5 text-left break-words whitespace-normal focus-visible:ring-2"
              >
                {text}
              </Button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function Detail({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || expanded) return;
    const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className="mt-1 text-[12.5px] text-muted-foreground">
      <p ref={ref} className={cn("break-words", !expanded && "line-clamp-2")}>
        {text}
      </p>
      {overflows || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-0.5 rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}
