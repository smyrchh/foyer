# ADR 0001 — Frontend: React + Vite

- **Status:** Accepted

## Context

Foyer needs a responsive browser interface with a small initial scope and room to grow into a watch-party app. The approved frontend stack is React, TypeScript, Vite, Tailwind CSS, shadcn/ui, and React Router.

## Options considered

- React with Vite, TypeScript, Tailwind CSS, shadcn/ui, and React Router.
- A server-rendered or full-stack framework.
- A different component framework or custom UI system.

## Decision

Use React + TypeScript + Vite. Use Tailwind CSS and shadcn/ui for styling and accessible primitives; use React Router for client-side routes.

## Positive consequences

- Small, familiar client application toolchain.
- Fast local feedback and static frontend deployment compatibility.
- Shared React ecosystem and typed UI code.

## Negative consequences

- Client-side routing and rendering do not provide server rendering by default.
- More decisions remain application-owned than in a full-stack framework.

## Conditions for reconsidering

Reconsider if measured product requirements need server rendering, framework-level routing/data loading, or capabilities the current stack cannot support simply.
