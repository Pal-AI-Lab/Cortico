# Contributing to Cortico

Cortico is pre-release.

## Philosophy

The framework stays small: a runtime for long-running persona bots, a reference Persona, and the
Worlds the reference bots use. What one bot, one platform or one operator needs is an extension
outside this repository. A change to `src/core` whose purpose is one bot's behavior is
declined; the accepted form is a hook the Persona fills in. [PHILOSOPHY.md](PHILOSOPHY.md) is
the reference for what is and is not the framework's job.

## The one rule

Contributors must understand and be able to explain all submitted code, including code written
with a coding agent. Pull requests that fail this requirement are closed.

## What is accepted

- Bug fixes in the runtime, the WebUI, the extension loader and the bundled Worlds and
  providers, with a test that fails before the fix.
- Boundary fixes: removing bot-specific semantics from `src/core`, moving a default to its
  owner.
- New Worlds and providers as extension packages (see [docs/extensions.md](docs/extensions.md)).
  A World enters this repository only when the reference bots use it and its tests run without
  any one operator's setup.
- Persona content (constitutions, notes, memories, people files) is not accepted and is not
  covered by the license.

## What is declined

- Features for the bundled Worlds. They are reference implementations of the World contract; a
  feature one deployment wants is kept in a fork or published as an extension. Their bugs are
  fixed.
- Shell features for the WebUI: managing several instances, accounts, a remote console. A
  product that needs them builds its own frontend on the HTTP API (AGENTS.md section 3).
- Workarounds for one machine's environment. When other programs fail the same way there (a
  proxy, security software, a driver), the reply names the cause and what the user can do, and
  the code stays as it is.
- Mechanisms that decide for the model: code that gives up, switches strategy or drops events on
  the agent's behalf. A World or a tool reports what happened, and the model decides.
- Compatibility for one model service in shared code. Where a service deviates from its
  protocol, its provider handles it, behind an option that is off unless that provider turns it
  on. The shared conversion and transport code changes only for input the protocol's reference
  service also rejects.

## Limits and guards

A cap, a queue bound, a timeout or a retry is accepted only with evidence that the failure it
prevents has happened: lines from a run directory, a crash, a profile. The value carries its
derivation from the path it protects, naming what produces the load and what drains it. A guard
the path cannot reach is dead code asserting a risk the code does not have; one that discards
real work when it fires says which work and why that is the better outcome. Looking safer is not
a reason.

The same holds for a fallback or a defensive branch. A fix covers the failure that was reported.
Lines that guard a neighbouring case nobody has observed go in their own pull request with their
own evidence, or are left out. A reset connection or a timeout says a request did not complete
and nothing about why; code does not treat one as the service refusing what the request
carried.

## Before opening an issue

- One problem per issue: what happened, what you expected, how to reproduce it.
- For a bot misbehaving at runtime, attach lines from its run directory (`data/runs/<run>/`),
  not a screenshot.
- For a bug, attach `git diff <tag>` against the Pal-AI-Lab/Cortico release your code is based
  on, or say you run the npm package or an unmodified release.
- For a feature request, say why a Persona hook, a World or an extension cannot do it today.
- A security problem goes through [SECURITY.md](SECURITY.md), not a public issue.

## Before opening a pull request

- Open an issue first for anything larger than a local fix.
- Every pull request must explain its changes in plain language, with at least one paragraph
  in Chinese and one in English.
- All submitted natural-language content, including descriptions, UI copy, prompts,
  documentation, code comments and commit messages, must be written and reviewed against the
  [AI slop checklist](AGENTS.md#ai-slop-checklist) before submission.
- Run `pnpm test` and `pnpm run typecheck`. Browser changes also require `pnpm typecheck:web`:

```bash
pnpm test
```

```bash
pnpm run typecheck
```

```bash
pnpm typecheck:web
```

- [AGENTS.md](AGENTS.md) is the review checklist.
- A pull request may cover more than one topic; a large one is asked to be split. Commit
  messages follow AGENTS.md.
- A change to an on-disk layout or to the meaning of already written content (event
  vocabulary, config keys, Memory layout) ships with a migration: dry-run by default, backup
  before writing, atomic replace, existing cursors stay valid. Users are never asked to clear
  their data.
- A pull request that removes or hides something a user can see says so in its description.
- A test runs the real component (AGENTS.md section 5). One that hand-builds a stand-in for the
  environment, such as a fake window or a fake animation clock, and asserts against the
  stand-in is not accepted.

## Replying and merging

For anyone who answers issues, reviews or merges.

- What is built, and how much of a request, is the maintainer's decision. Until it is made, a
  reply states what was verified and what is needed from the reporter. It announces no plan and
  rules no part of the request out.
- A cause named in a reply is checked against the evidence in the thread: the attached
  diagnostics, the run directory lines, the code. Reports are often written with a model, so
  the function names, line numbers and causes they give are verified before being repeated.
- A failure attributed to an upstream service is reproduced against that service directly
  before code changes for it.
- A fix that has shipped is named by its version. One that has not is "the next release".
- One person merges into `main` at a time. Before merging someone else's pull request, read
  its current commits and comments again; if someone has pushed, commented or asked a question
  that is still open, it waits.
- Check the base branch before merging. In a stack, retarget the pull requests above to `main`
  first and delete branches only after the whole stack is in.
- PR Gate reports as inline review comments. A passing check does not mean there are none.

## Conduct

[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies to issues, pull requests and reviews.

## Licensing

MIT, inbound = outbound. You keep the copyright to your work; there is no contributor license
agreement. No third-party code, data tables or assets unless their license allows it and the
required notice travels with the file.

## Questions

Open an issue. There is no chat channel yet.
