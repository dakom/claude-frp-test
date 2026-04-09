# claude-frp-test

A TypeScript library project scaffolded for AI-assisted development with Claude Code.

## Getting Started

```bash
bun install
bun run test      # run tests
bun run build     # bundle to dist/
bun run lint      # type-check
```

## Project Structure

```
.
├── CLAUDE.md                  # Root instructions for Claude Code (auto-loaded)
├── .claude/
│   ├── instructions/          # Additional instruction files (loaded on demand)
│   │   └── README.md
│   └── skills/                # Custom Claude Code skills
│       └── README.md
├── src/
│   └── index.ts               # Library entry point — re-export from submodules
├── tests/
│   └── index.test.ts          # Unit tests (vitest)
├── tsconfig.json              # TypeScript config (strict mode)
├── tsup.config.ts             # Bundler config (ESM + CJS output)
├── vitest.config.ts           # Test runner config
└── package.json
```

## How to Give Claude Instructions

| What | Where | Notes |
|------|-------|-------|
| **Project-wide instructions** | `CLAUDE.md` | Auto-loaded every conversation. Keep it concise. |
| **Topic-specific instructions** | `.claude/instructions/*.md` | Architecture, API design, domain knowledge, etc. Reference from CLAUDE.md. |
| **Reusable skills** | `.claude/skills/*.md` | Custom slash-command prompts for Claude Code. |
| **Per-directory overrides** | Any subdirectory's `CLAUDE.md` | Loaded when Claude works in that directory. |

### Adding new instructions

1. Create a `.md` file in `.claude/instructions/` (e.g., `api-design.md`).
2. Write the context or rules you want Claude to follow.
3. Optionally reference it from the root `CLAUDE.md` so Claude knows to look there.

## Tech Stack

- **Bun** — runtime and package manager
- **TypeScript** — strict mode, ES2022 target
- **Vitest** — unit testing
- **tsup** — bundling (ESM + CJS dual output with declarations)
