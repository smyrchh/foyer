# Contributing to Foyer

[Start a disposable room](docs/development/setup.md), then try both sides in separate browser profiles. Read the [AI and contributor engineering guidelines](docs/ai/GUIDELINES.md) and [system map](docs/architecture/overview.md) before changing a boundary.

- Keep changes focused. A bug fix should include a reproduction or regression test. For player changes, try host and viewer, keyboard, a small viewport and a reconnect.
- Update Zod contracts alongside both consumers. Keep authorization in server handlers. Add new migrations for schema changes and test them only against isolated local data.
- Keep original media local. Use generated fixtures or rights-cleared material and document its source. Exclude credentials, real invites, traces, temporary captures and personal media from commits.
- Run `npm run verify` after installing Chromium. If a platform check is unavailable, describe what remains unverified. Review the diff before submitting a pull request.
- Update [the relevant guide](docs/README.md) when behavior changes. Record consequential tradeoffs in a new ADR. Preserve historical decisions.

Use [private reporting](SECURITY.md) for vulnerabilities. There is currently no project-wide license. Clarify reuse and contribution terms with the repository owner before redistributing code.
