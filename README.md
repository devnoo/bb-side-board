# bb-side-board

A [bb](https://getbb.app) plugin that keeps an overview of the questions your agents ask you.

Agents ask questions mid-reply, between a diff and a test run, and the questions scroll away.
You answer one, miss the next, and the agent waits on a decision you never saw. Side board pulls
every question into a panel beside the thread, numbered `Q1`, `Q2`, …, with the agent's
recommendation and alternatives. Answer in chat with `Q2 postgres`, or `go` to accept every
recommendation. The agent closes each question as soon as it is answered.

The same panel collects the bugs an agent noticed but was not asked to fix (`B1`) and the work it
deferred (`T1`). Open items come first; closed ones stay visible with their resolution.

The panel has two styles. **Tabs** (the default) gives Questions, Todos and Bugs a tab each, plus an
All tab, with Open / Blocking / Closed / All filters. Click a question's recommendation or an
alternative to add `Q2 <answer>` to the message box; nothing is sent until you send it.
**Markdown** shows the whole board as one formatted page.

| Tabs (default) | Markdown |
| --- | --- |
| ![Tabs style: Questions tab with a blocking question, answer buttons, and answered questions under Closed](docs/side-board-tabs.png) | ![Markdown style: questions with recommendations, todos, bugs, and a Closed list](docs/side-board-markdown.png) |

```
 agent turn ──► board_add / board_close / board_list   (agent tools)
     ▲                    │
     │ instructions       ▼
     │ (every thread)   bb.storage.kv  board:<threadId>
     │                    │ realtime
     │                    ▼
     │              ┌──────────────┐
     │              │ Side board   │  Questions · Bugs · Todos
     │              │ panel + badge│  answer in chat: "Q3 clerk" / "go" (Tabs: click to fill)
     │              └──────────────┘
 thread.idle ──► safety net: reply raised or finished something
                 without touching the board → one reminder
```

## Install

```sh
bb plugin install git:https://github.com/devnoo/bb-side-board@semver:^0.1.0
```

Threads that are already running pick it up when their next session starts.

### bb plugin store

Side board isn't in the in-app plugin store yet. The listing is submitted in
[get-bb/marketplace#693](https://github.com/get-bb/marketplace/pull/693), and the maintainers' review
passed: v0.1.0 installs and loads on bb 0.47.1. The PR is on a store-wide hold, because the combined
catalog file would go over its 1 MiB limit with this entry added. Nothing in the plugin needs to change.
The maintainers will recheck it once the catalog has room.

Until then, install with the command above. You get the same plugin, and `bb plugin update` follows new
releases.

## Settings

| Key | Default | |
| --- | --- | --- |
| `nudge` | `true` | Remind an agent that asked a question, mentioned a bug or deferred work, or finished open work, without updating the board. One reminder per turn at most. |
| `panelStyle` | `tabs` | `tabs`: one tab per kind with filters and clickable answers. `markdown`: one formatted page. Open panels switch without a reload. |
| `emoji` | `true` | Status markers (⬜ 🔒 ✅ 🟢 🔴) in the Markdown style. Tabs never uses emoji. |

```sh
bb plugin config side-board set nudge false
bb plugin config side-board set panelStyle markdown
bb plugin config side-board set emoji false
```

## Develop

```sh
npm install
npm test            # board logic
npm run typecheck
bb plugin build
bb plugin install path:$PWD   # then: bb plugin dev
```

| File | Role |
| --- | --- |
| `board.ts` | data model, id allocation, close, idle heuristics, panel view model and Markdown. Pure, unit-tested |
| `server.ts` | tools, contributed instructions, safety net, RPC + realtime |
| `app.tsx` | side-panel tab (picks the style) and header badge |
| `board-tabs.tsx` | the Tabs style: tabs, filters, answer buttons |
| `skills/side-board/SKILL.md` | the agent-facing contract |

The `components/ui/` files are vendored bb UI components (shadcn model).

## Release

Tag `vX.Y.Z` and push. `bb plugin update` follows the semver range. Never move a tag.

## License

MIT
