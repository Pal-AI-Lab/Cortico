<!-- Owner: scripts/publish-package.ts, src/extensions/runtime.ts -->

# cortico

Framework sources for [Cortico](https://github.com/Pal-AI-Lab/Cortico), published so that an
extension package resolves `cortico/*` while it is being written.

An extension supplies one World, one provider or one bot, and imports the framework by its path
under `src/`:

```ts
import type { WorldDefinition } from 'cortico/world.ts';
import type { EventEnvelope, WorldHost } from 'cortico/core/types.ts';
```

`cortico/bots/cormini/` is the one bot open to other bots: a bot package can extend its Persona class.
Its files are not a stable interface; a change to them is listed in the release notes.

Inside a running instance those specifiers are resolved by the host's module hook to the
framework that instance runs. This package supplies the same files to the editor, the type
checker and the test runner. It has no entry point and starts nothing.

## Install

```bash
pnpm add -D cortico
```

Each extension kind has its own contract version — world 6, provider 6, bot 7 — and a package
declares its own as `"cortico": { "kind": "world", "api": 6 }` in its `package.json`. This
package's minor version tracks the framework, so pin the range your extension was written against.

`templates/extension/` in the repository holds a ready package for each kind, and
[docs/extensions.md](https://github.com/Pal-AI-Lab/Cortico/blob/main/docs/extensions.md) states
the packaging rules.

## Running a bot

Deployments, bot packages and the WebUI live in a checkout of the repository, which is
where a bot runs from:
[Quick Start](https://github.com/Pal-AI-Lab/Cortico#quick-start).

MIT licensed.
