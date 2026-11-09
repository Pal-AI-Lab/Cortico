<!-- Owner: bots/cormini/index.ts -->

# bots/cormini

The smallest complete Cortico bot; its default display name is 可缇mini. The `Cormini`
persona class is also the base class of `CortiSoulmate` (`bots/corti-soulmate/`) and
`CortiV` (`bots/cortiv/`); variants are independent classes, never constructor flags.

## Run it

```bash
pnpm start cormini
```

Needs an API key for the active endpoint: `DEEPSEEK_API_KEY` for the seeded DeepSeek
instance, in the process environment or in the endpoint's `.env` under
`<deployment root>/providers/<endpoint>/` (the WebUI's provider page can write it there).
The package holds no deployment; see
[`bots/README.md`](../README.md) for what lives where.
Open `http://127.0.0.1:7788/` and talk to it in the console view.

## What it does

World tool definitions are loaded on demand through `discover_tools`. The tool searches names
and descriptions and loads selected names for subsequent model calls. Loaded tools remain available
across context handoffs and restarts until the session is cleared or their World is hidden.

- **The workspace is the memory.** `workspace/` is the whole of it. The bot works on it
  with the standard file toolset: `read_file` (a line range or the whole file; as a fallback,
  a file longer than `(1 - softRatio) × maxTokens` characters read without a range returns
  its opening lines), `write_file`, `edit_file`
  (exact-string replace), `append_file`, `delete_file` (one file), `move_file` (a file or a folder; as a
  fallback for the model's output limit, it also cuts a line range from one file into
  another), `list_files` (folded directory listing) and `glob_files` (by name pattern),
  both with each file's size and modified date, and
  `grep_files` (by content); nothing else survives a context handoff. The file listing is
  part of the system prefix, so the bot always knows what it has.
- **The constitution is the prefix.** `persona/CONSTITUTION.seed.md` initializes
  `workspace/CONSTITUTION.md` on first run; the workspace copy is loaded verbatim on every
  session. Edits by hand or by the bot take effect at the next session start.
- **One session by default.** `declareSessions()` returns a single persistent session that
  receives events. `onHandoff()` returns `tail: null`, handing the rebuild back to
  the Core (the recent tail carries over mechanically).
- **Console only.** No platform adapters.
- **Soft-boundary jot warning.** At batch end it checks `sessionInfo` token gauges
  against a fixed 0.85 ratio: one warning round to write things down, then it requests
  the handoff itself (the Core keeps only the over-budget hard clamp). As a fallback, when the
  input of the first request after a handoff (`sessionInfo().openingTokens`) is still above the
  soft threshold, the prefix file listing drops to top-level entries with counts and one more
  handoff is requested, and the bot is asked once per threshold to tidy its memory; if the first
  request after that handoff is still above, pressure warnings and handoff requests stop at that
  threshold until the count falls back under it or the threshold changes. The first
  step is logged as a warning and the second as an error; both log lines name what the operator
  can do: a larger context stage budget raises the soft threshold, and a shorter standing prompt,
  fewer standing memory files and fewer Worlds make the context after a handoff smaller. The Core's forced handoff at the model's input limit
  is not affected.
  In the prefix listing, a subtree whose paths total more than `(1 - softRatio) × maxTokens`
  characters is folded into one line with its file count.

The livestream memory system (viewer profiles with first-seen recall, post-handoff
parallel dream) is **not** here — it is `CortiV`'s own behavior, see
[`bots/cortiv/`](../cortiv/README.md).

## Scope

Cormini does not implement the reference persona's optional subsystems:

layered memory (MEMORY 0–4) · subconscious paths (association / rumination / dream) ·
proposals and constitutional review · draft-then-confirm gates · platform worlds ·
version history and checkpoints · usage accounting

## Framework-derived WebUI

`index.ts` contributes only its own WebUI Provider (model tiers); the console chat panel
comes from the console module's own provider. `createBot()` derives events, logs, sessions, status,
storage, pause/resume, configuration, tool-library, and IO-module WebUI surfaces from
the Core fields.
