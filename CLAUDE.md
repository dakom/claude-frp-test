# CLAUDE.md — Agent Instructions

This file is automatically loaded by Claude Code at the start of every conversation.

## Project Overview

<!-- Describe what this project is and what it does -->
TypeScript library (scaffolding phase — no domain logic yet).

## Architecture

<!-- Describe the high-level architecture, key modules, and how they connect -->
- `src/` — library source code
- `src/index.ts` — public API entry point
- `tests/` — unit tests (vitest)
- `.claude/` — agent instructions, skills, and context

## Tech Stack

- **Runtime / Package Manager:** Bun
- **Language:** TypeScript (strict mode)
- **Testing:** Vitest
- **Bundling:** tsup (ESM + CJS output)

## Commands

- `bun install` — install dependencies
- `bun run build` — bundle the library
- `bun run test` — run unit tests
- `bun run test:watch` — run tests in watch mode
- `bun run lint` — type-check with tsc

## Conventions

<!-- Add project-specific conventions here -->
- Write tests for all public API surface.
- Prefer pure functions where possible.
- Keep `src/index.ts` as the barrel export — re-export from submodules.

## Instructions for Claude

<!-- Add behavioral instructions for Claude Code here -->
- Read this file and `.claude/instructions/` before starting work.
- Run tests after making changes.
- Do not add dependencies without asking.
