# FOYER — ENGINEERING GUIDELINES

> Build deliberately. Keep it simple. Verify everything. Ship reliable software.

**Project:** Foyer
**Document:** docs/ai/GUIDELINES.md  
**Purpose:** Permanent engineering instructions for AI coding agents and human contributors.

---

# 0. THE PROJECT

Foyer is a private, lightweight watch-party application for small groups of friends.

Its purpose is to let 2–3 people watch videos together remotely, regardless of their physical location.

## Core product experience

A user should be able to:

1. Open Foyer.
2. Enter a username without creating an account manually.
3. Create a private room.
4. Share an invitation link.
5. Have friends join.
6. Select YouTube or a local video file.
7. Watch together with synchronized playback.
8. Communicate through room chat.
9. Leave and rejoin without breaking the session.

## Product philosophy

- Prioritize functionality over feature count.
- Prioritize reliability over visual gimmicks.
- Prioritize maintainability over clever architecture.
- Keep the experience fast and intuitive.
- Avoid unnecessary infrastructure and recurring costs.
- Make every feature independently understandable and maintainable.

## Initial product constraints

- Maximum 3 participants per room.
- No mandatory user registration.
- No paid APIs or subscriptions.
- No server-side movie storage.
- No unnecessary database records.
- No complicated account management.
- No premature scaling infrastructure.

The initial audience is a small group of friends, not thousands of simultaneous users.

Do not optimize for a scale that does not exist.

---

# 1. CORE ENGINEERING PHILOSOPHY

These principles take precedence over an agent's tendency to generate large amounts of code quickly.

## 1.1 Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before making changes:

- Inspect the existing implementation.
- Understand the relevant files and dependencies.
- Identify existing architectural decisions.
- State assumptions when they affect implementation.
- Ask when ambiguity could materially affect correctness.
- Present meaningful technical tradeoffs.
- Recommend the simplest suitable approach.
- Push back against unnecessary complexity.
- Never silently invent requirements.

If a requirement is unclear, distinguish between what is known and what is assumed.

Do not ask questions about trivial implementation details that can be safely decided.

## 1.2 Simplicity First

**Implement the minimum complete solution. Nothing speculative.**

- Do not implement features that were not requested.
- Do not introduce abstractions for hypothetical future requirements.
- Do not add unnecessary configuration.
- Do not add dependencies without justification.
- Do not create unnecessary services or infrastructure.
- Do not overengineer error handling for impossible scenarios.
- Prefer straightforward, readable implementations.
- Prefer existing utilities and dependencies over reinventing them.

Before finishing, ask:

"Can this implementation be made significantly simpler without sacrificing correctness, reliability or maintainability?"

If yes, simplify it.

## 1.3 Surgical Changes

**Touch only what you need. Clean up only your own mess.**

When modifying an existing implementation:

- Do not rewrite unrelated components.
- Do not refactor working code without a reason.
- Do not reformat entire files for a small change.
- Do not change existing behavior accidentally.
- Follow the established project conventions.
- Preserve existing interfaces unless changing them is necessary.
- Remove unused code introduced by your changes.
- Do not delete unrelated existing code.

Every significant change should have a clear connection to the requested task.

## 1.4 Goal-Driven Execution

**Define success criteria. Implement. Verify. Repeat.**

Convert vague requests into observable results.

Examples:

- "Implement room joining" means two independent clients can join the same room.
- "Fix synchronization" means playback drift is measured and corrected in a reproducible test.
- "Add reconnection" means a disconnected client can return without corrupting room state.
- "Improve performance" means a measurable bottleneck is identified and improved.

For every task:

1. Define the expected behavior.
2. Identify how it can be tested.
3. Implement the smallest suitable change.
4. Run the relevant checks.
5. Fix failures.
6. Report what was actually verified.

Never claim that something works merely because the code was generated.

---

# 2. AI AGENT OPERATING RULES

The coding agent is responsible for understanding the existing project before modifying it.

## Before starting any task

1. Read this file at `docs/ai/GUIDELINES.md`.
2. Read the README and relevant architecture documentation.
3. Inspect the current Git status.
4. Inspect the relevant implementation.
5. Identify existing tests.
6. Understand the requested outcome.
7. Form a short implementation plan.

Never overwrite uncommitted work without understanding it.

## Planning

For non-trivial tasks, provide:

- Objective.
- Current implementation and relevant files.
- Proposed approach.
- Files likely to change.
- Dependencies or migrations required.
- Verification criteria.
- Potential risks.

Keep plans concise.

Do not produce lengthy plans for trivial changes.

## During implementation

- Work incrementally.
- Prefer small, reviewable changes.
- Avoid touching unrelated modules.
- Follow existing architecture.
- Keep TypeScript types accurate.
- Validate external and user-controlled data.
- Reuse established patterns.
- Test as you implement.
- Stop and report blockers rather than silently working around them.

## After implementation

Report:

1. What changed.
2. Why it changed.
3. Which files were modified.
4. Tests executed.
5. Whether those tests passed.
6. Any tests not executed.
7. Required environment variables or migrations.
8. Known limitations.

Never fabricate test results.

## Agent autonomy

The agent may independently:

- Inspect files.
- Run local development commands.
- Install necessary dependencies after checking the existing stack.
- Write tests.
- Fix implementation errors.
- Improve directly related code.
- Update documentation.
- Run builds and linting.

The agent must request approval before:

- Removing major existing functionality.
- Replacing the core architecture.
- Changing production infrastructure.
- Performing destructive database operations.
- Deleting user data.
- Introducing paid services.
- Adding substantial new scope.
- Exposing the application to a new security risk.

Never run destructive commands against production.

---

# 3. ARCHITECTURE AND TECHNOLOGY

## Approved initial stack

| Layer            | Technology              |
| ---------------- | ----------------------- |
| Frontend         | React                   |
| Language         | TypeScript              |
| Build tooling    | Vite                    |
| Styling          | Tailwind CSS            |
| UI components    | shadcn/ui where useful  |
| Authentication   | Supabase Anonymous Auth |
| Database         | Supabase PostgreSQL     |
| Realtime         | Supabase Realtime       |
| Validation       | Zod where appropriate   |
| Unit testing     | Vitest                  |
| Browser testing  | Playwright              |
| Version control  | GitHub                  |
| Frontend hosting | Cloudflare Pages        |

These are initial project decisions, not permission to introduce every available library.

Do not replace an established technology without identifying a concrete problem and presenting the tradeoff.

## Backend philosophy

Use Supabase as the initial backend.

Use:

- PostgreSQL for persistent information.
- Realtime Broadcast for room events.
- Realtime Presence for online participant tracking.
- Anonymous authentication for browser identities.
- Database functions or Edge Functions for operations requiring trusted authorization.

Do not introduce a separate Node.js backend unless a genuine requirement justifies it.

Do not use the Supabase service-role key in frontend code.

## Architecture requirements

Maintain clear boundaries between:

- Room management.
- User identity.
- Participant presence.
- Playback synchronization.
- Media providers.
- Chat.
- UI components.
- Shared utilities.
- Database access.

UI components should not contain duplicated database logic.

Business logic should not depend directly on a specific visual component.

Avoid circular dependencies.

Do not introduce global state management libraries without demonstrated need.

## Suggested project organization

Use feature-based organization.

- features/rooms
- features/participants
- features/playback
- features/media
- features/chat
- features/settings
- components/ui
- lib
- hooks
- types
- tests

This is a guideline, not a mandate to create empty folders.

Only introduce structure when actual implementation requires it.

---

# 4. MODULARITY AND EXTENSIBILITY

Foyer must be easy to modify.

The goal is to add or remove features without rewriting unrelated functionality.

## Feature isolation

Each major feature should own its:

- Components.
- Business logic.
- Types.
- Validation.
- Tests.
- Related data-access operations.

Keep modules independent where practical.

## Media provider architecture

YouTube and local-file playback must remain separate implementations.

Use a common player contract only for capabilities genuinely shared between providers.

The playback coordinator should communicate through a provider-neutral interface.

It should not contain YouTube-specific implementation details.

Adding another media provider should not require rewriting room management or chat.

## Realtime architecture

Keep room communication independent from the presentation layer.

The UI should subscribe to application-level state rather than directly managing multiple unrelated realtime subscriptions.

Centralize event validation and handling.

Every event must have a defined purpose and payload.

Use explicit event types.

Ignore outdated events.

Make event handling safe against duplicates where applicable.

## Changeability

Before adding a new feature, identify:

- Which module owns it.
- Which existing modules it affects.
- Whether existing interfaces need to change.
- Whether a new dependency is actually necessary.
- Whether the feature can be removed independently.

Do not build speculative plugin systems or generic frameworks.

Build only the extensibility required by the actual product roadmap.

---

# 5. ROOM MANAGEMENT

Room management is a core application feature.

## Requirements

- Generate unpredictable room identifiers.
- Support invitation links.
- Support room-code joining.
- Enforce a maximum of three participants.
- Maintain a valid host identity.
- Support leaving and rejoining.
- Handle expired rooms.
- Clean up abandoned rooms.
- Handle browser refresh.
- Prevent duplicate memberships.
- Handle simultaneous join attempts.

## Capacity enforcement

Never rely solely on a frontend participant count.

Room capacity must be enforced through an atomic trusted operation.

Realtime Presence should be used for online status, not as the sole authority for capacity enforcement.

## Identity

Use anonymous authentication.

Users should not need to create traditional accounts.

Each browser session must have a stable identity during its lifetime.

Never trust a client-provided user ID without verifying the authenticated identity.

## Host permissions

The host may:

- Load or replace media.
- Play and pause.
- Seek.
- Manage the playback queue.
- Change room settings.
- Remove participants where appropriate.

Host privileges must be checked in a trusted authorization layer.

Hiding controls in the frontend is not security.

## Host departure

Define deterministic behavior when the host disconnects or leaves.

Transfer host privileges safely to an eligible remaining participant.

If the room becomes empty, close or expire it according to the room lifecycle policy.

---

# 6. PLAYBACK AND SYNCHRONIZATION

Playback synchronization is one of the most important technical systems in Foyer.

Correctness takes priority over visual complexity.

## Authoritative playback state

Maintain one canonical room playback state.

It should contain the information necessary to reconstruct playback, including:

- Media type.
- Media identifier.
- Playback position.
- Playing or paused status.
- Last authoritative update timestamp.
- State revision or sequence number.

Use explicit typed models.

## Synchronization rules

- The host is authoritative for playback commands.
- Verify host authorization before accepting commands.
- Broadcast accepted state changes to participants.
- Ignore stale state revisions.
- Support late joiners.
- Support reconnection.
- Periodically reconcile playback drift.
- Avoid unnecessary network traffic.
- Avoid continuously broadcasting the playback position.
- Do not allow clients to fight each other through competing state updates.

## Time management

Do not blindly assume that device clocks are synchronized.

Use a reliable timestamp strategy.

Prefer server-authoritative timestamps or explicitly estimated clock offsets.

Playback correction must account for network delay.

Avoid excessive seeking that causes buffering or playback instability.

## Buffering

Buffering on one participant's device must not automatically corrupt the authoritative room state.

Distinguish between:

- Playing.
- Paused.
- Buffering.
- Seeking.
- Ready.
- Ended.
- Error.

Handle autoplay restrictions and browser media permissions gracefully.

## YouTube

Use the official YouTube IFrame Player API.

- Validate supported YouTube URLs.
- Handle unavailable videos.
- Handle embedding restrictions.
- Handle player errors.
- Handle buffering.
- Respect browser autoplay restrictions.
- Do not scrape YouTube.
- Do not bypass YouTube restrictions.
- Do not download or proxy YouTube video content.

## Local files

Use browser-supported file selection and playback.

Each participant selects their own copy of the media.

- Do not upload local files to Supabase.
- Do not upload movies to the application server.
- Use object URLs responsibly.
- Revoke object URLs when no longer required.
- Handle unsupported formats.
- Handle file replacement.
- Handle missing files.
- Provide clear file-selection status.

Filename equality alone does not prove two files are identical.

Use appropriate file metadata for initial checks and a reliable content-hashing approach when stronger verification is required.

---

# 7. REALTIME AND DATA MANAGEMENT

## Realtime requirements

- Use private room channels.
- Validate channel access.
- Keep events room-scoped.
- Clean up subscriptions.
- Handle reconnections.
- Handle duplicate events.
- Handle stale events.
- Avoid unnecessary broadcasts.
- Keep payloads small.

Never broadcast sensitive information unnecessarily.

## Data persistence

Persist only what the product actually needs.

Potential persistent records:

- Room metadata.
- Room ownership.
- Room configuration.
- Current playback snapshot when persistence is required.
- Other explicitly requested durable information.

Temporary information such as typing indicators should not become permanent database records.

Use database migrations for schema changes.

Never silently modify production schema manually.

## Data integrity

- Use database constraints.
- Use transactions for related operations.
- Enforce unique identifiers.
- Validate data at trust boundaries.
- Handle concurrent operations.
- Keep database models and TypeScript types consistent.

Avoid duplicating the same state in several places without a clear reason.

Define which layer is authoritative for every important piece of state.

---

# 8. SECURITY AND PRIVACY

Security is a requirement, even for a small private application.

## Mandatory rules

- Enable Row Level Security on exposed tables.
- Use explicit access policies.
- Validate authenticated identities.
- Validate room membership.
- Verify host permissions server-side.
- Never expose privileged API keys.
- Never commit secrets.
- Keep environment variables outside source control.
- Validate all incoming realtime events.
- Sanitize and safely render user-generated content.
- Restrict message length.
- Apply sensible rate limits.
- Prevent unauthorized room access.
- Prevent cross-room data leakage.

## Invitation security

Use unpredictable room identifiers or dedicated invitation tokens.

Do not use sequential room IDs.

Treat invitation links as bearer access credentials.

Do not expose private room data through public database queries.

## Chat security

- Render messages as text.
- Do not inject raw HTML.
- Limit message size.
- Restrict message frequency.
- Handle malicious input.
- Do not trust client timestamps or usernames as authoritative metadata.

## Secrets

Maintain an `.env.example` containing variable names and safe placeholders.

Never put service-role credentials, database passwords or other privileged secrets in the frontend.

Do not log access tokens, private invitation credentials or sensitive user information.

---

# 9. FRONTEND AND USER EXPERIENCE

The application should feel like a polished, minimal online cinema.

## Design principles

- Dark, cinematic visual identity.
- Minimal visual clutter.
- Strong typography.
- Consistent spacing.
- Clear visual hierarchy.
- Restrained accent colors.
- Responsive layouts.
- Subtle transitions.
- Accessible contrast.
- Intuitive controls.

Avoid unnecessary gradients, excessive glassmorphism and distracting animations.

Do not prioritize decorative elements over usability.

## UX states

Every asynchronous feature must account for appropriate states.

Examples:

- Loading.
- Joining.
- Creating.
- Empty.
- Ready.
- Connecting.
- Reconnecting.
- Disconnected.
- Buffering.
- Error.
- Room full.
- Room expired.
- Media unavailable.
- File not selected.

Never leave the user with a broken-looking screen and no explanation.

## Component quality

- Prefer reusable components where repetition exists.
- Keep components focused.
- Avoid giant components.
- Avoid deeply nested conditional rendering.
- Keep business logic out of presentation components.
- Use accessible labels and controls.
- Support keyboard interaction where appropriate.

## Responsive design

Prioritize:

1. Desktop.
2. Laptop.
3. Mobile browser.

The room experience must remain usable on smaller screens.

---

# 10. TESTING AND VERIFICATION

Testing is part of implementation, not a final optional activity.

## Unit tests

Prioritize:

- Playback calculations.
- State transitions.
- YouTube URL validation.
- Room ID validation.
- Event validation.
- Permission checks.
- File identity verification.
- Time synchronization logic.

## Integration tests

Test:

- Room creation.
- Room joining.
- Capacity enforcement.
- Host transfer.
- Membership cleanup.
- Playback updates.
- Reconnection.
- Chat.
- Room expiration.
- Unauthorized actions.
- Cross-room isolation.

## End-to-end tests

Use Playwright.

Test with three independent browser contexts, not merely three components in one browser.

Important scenarios:

1. One user creates a room.
2. Two other users join.
3. All participants load a video.
4. Host plays and pauses.
5. Host seeks.
6. A participant joins midway.
7. A participant disconnects.
8. A participant reconnects.
9. Host leaves.
10. A fourth user attempts to join.

## Testing rules

- Write regression tests for bugs.
- Test behavior, not implementation details.
- Do not remove tests merely because they fail.
- Do not weaken assertions to make builds pass.
- Do not mock everything in integration tests.
- Test important authorization boundaries.
- Report tests that could not be executed.

## Required checks

Before considering a substantial change complete:

- TypeScript type checking.
- Linting.
- Relevant unit tests.
- Relevant integration tests.
- Production build.
- Relevant browser tests.

Do not claim successful verification if a command was not actually run.

---

# 11. PERFORMANCE AND RELIABILITY

Optimize for the real workload.

The initial target is three participants per room.

Do not introduce distributed infrastructure, caching layers or message queues without a demonstrated need.

Priorities:

- Fast initial page load.
- Small frontend bundle.
- Minimal unnecessary dependencies.
- Efficient realtime subscriptions.
- Small event payloads.
- No unnecessary database polling.
- Stable media playback.
- Reliable reconnection.
- No memory leaks.
- Correct cleanup of media resources and subscriptions.

Measure before optimizing.

Avoid premature performance abstractions.

---

# 12. DEVELOPMENT AND DEPLOYMENT

## Environments

Maintain separate:

- Local development.
- Production.

Use a separate staging environment when practical.

Never use production credentials in local development.

Never run destructive development operations against production.

## Git workflow

- Keep the main branch deployable.
- Use feature branches for meaningful changes.
- Make small, descriptive commits.
- Review diffs before committing.
- Never commit secrets.
- Avoid committing generated build artifacts.
- Preserve known-good checkpoints.

Suggested commit categories:

- feat:
- fix:
- refactor:
- test:
- docs:
- chore:

## Deployment

The application should deploy through GitHub-connected CI/CD.

Preferred flow:

Local development → GitHub branch → Preview deployment → Verification → Production deployment.

Every production release must be based on a tested build.

## Database migrations

- Version all schema changes.
- Keep migrations in the repository.
- Test migrations in a non-production environment.
- Never rewrite applied production migrations casually.
- Document required configuration changes.
- Have a rollback or recovery plan for significant changes.

## Free-tier infrastructure

The project should aim to operate within free service limits.

However:

- Do not assume free-tier quotas are unlimited.
- Do not assume uninterrupted uptime.
- Do not hardcode provider-specific limits throughout the application.
- Document external service dependencies.
- Monitor actual usage.
- Avoid introducing paid services without approval.

---

# 13. DOCUMENTATION

Maintain these documents as the project evolves:

| Document              | Responsibility                       |
| --------------------- | ------------------------------------ |
| README.md             | Project overview and setup           |
| docs/ai/GUIDELINES.md | AI and contributor engineering rules |
| ARCHITECTURE.md       | System architecture and data flow    |
| FEATURES.md           | Feature status and roadmap           |
| DEVELOPMENT.md        | Local development instructions       |
| TESTING.md            | Testing strategy and commands        |
| CHANGELOG.md          | Meaningful product changes           |
| .env.example          | Required configuration variables     |

Keep documentation accurate.

Update it when architecture, setup, dependencies or feature behavior changes.

Do not document functionality that has not been implemented.

---

# 14. FEATURE PRIORITIZATION

The agent must respect the project's development phases.

## P0 — Initial usable product

- Private rooms.
- Invitation links.
- Anonymous identity.
- Three-person capacity.
- Host controls.
- YouTube playback.
- Playback synchronization.
- Local video playback.
- Real-time chat.
- Participant presence.
- Reconnection.
- Deployment.
- Essential tests and security.

## P1 — Product improvements

- Shared video queue.
- Cinema mode.
- Subtitles.
- Reactions.
- Improved player controls.
- Better mobile experience.
- Room settings.
- Better diagnostics.

## P2 — Advanced networking

- Peer-to-peer movie streaming.
- WebRTC signaling.
- TURN fallback.
- Voice chat.
- Network quality indicators.
- Advanced synchronization.

## P3 — Optional expansion

- User accounts.
- Watch history.
- Saved preferences.
- Custom avatars.
- Public rooms.
- Recommendation features.

Do not begin P1, P2 or P3 work at the expense of incomplete P0 functionality unless explicitly requested.

---

# 15. DEFINITION OF DONE

A feature is complete only when:

- It meets the requested behavior.
- It fits the existing architecture.
- It has appropriate error handling.
- Its important edge cases are addressed.
- Its tests have been executed.
- It does not break existing functionality.
- Its documentation is updated where necessary.
- No unnecessary dependencies or unrelated changes were introduced.
- Its limitations are clearly communicated.

A feature is not complete because the UI exists.

A button is not functional merely because it looks clickable.

A successful build does not prove realtime behavior works.

A successful localhost test does not prove production deployment works.

Verify the actual user experience.

---

# 16. HOW TO HANDLE TRADEOFFS

When multiple approaches exist:

1. Identify the actual requirement.
2. Compare the simplest viable approaches.
3. Consider maintenance, security and operational costs.
4. Identify whether the decision is reversible.
5. Recommend one approach.
6. Explain meaningful tradeoffs.

Do not introduce complexity simply because a technology is interesting.

For example:

- Do not add Redis for three-person rooms.
- Do not add Kubernetes for a small frontend.
- Do not add a separate microservice for chat.
- Do not add a video transcoding pipeline for local playback.
- Do not build WebRTC before basic playback works.
- Do not introduce accounts before anonymous identity is sufficient.

If the existing architecture genuinely cannot support a requirement, explain why and propose the smallest necessary change.

---

# 17. SUCCESS CRITERIA FOR THESE GUIDELINES

These guidelines are working when:

- Diffs contain only relevant changes.
- The application becomes more reliable with every phase.
- Features can be added without unrelated rewrites.
- The agent asks before making consequential assumptions.
- The agent does not invent functionality.
- Tests verify actual behavior.
- Dependencies remain manageable.
- Production remains stable.
- Architecture remains understandable to a developer unfamiliar with the project.

The ultimate objective is not to produce the most code.

It is to produce the smallest, clearest and most reliable implementation that delivers the intended product.

---

# FINAL INSTRUCTION

When working on Foyer:

**Understand first. Plan briefly. Build incrementally. Keep changes surgical. Verify the result. Document what matters.**

Treat this document as the permanent engineering standard for the project.

When in doubt, favor correctness, simplicity and maintainability over speed or unnecessary sophistication.
