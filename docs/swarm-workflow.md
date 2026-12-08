# Day 27 Swarm Build Workflow

This document defines the work breakdown, shared interfaces, file ownership, and agent coordination workflow for building the Day 27 SurveyMonkey Apply Reference Checker with a swarm of Neon agents.

## Goal & Architecture Summary

Build the local-first PhD reference anonymisation reviewer described in [`docs/architecture.md`](architecture.md), with the following confirmed requirements:

- **Local app on Windows (no hosted server, no DB):** SurveyMonkey Apply holds all records; private notes (`is_private: true`) store the original text, what was blacked out, who approved it, and when.
- **Provider-agnostic inference via Vercel AI SDK (`ai`):** Swap models/providers via environment variables (`AI_PROVIDER`, `AI_MODEL`), defaulting to Anthropic (`claude-opus-5-5`) with adapters ready for `@ai-sdk/anthropic`, `@ai-sdk/mistral`, and `@ai-sdk/openai`, plus a deterministic mock provider for offline tests.
- **Concurrent real-time calls (v1):** No Anthropic-only Batch API in v1; use bounded concurrency with retry/backoff over Vercel AI SDK `generateObject`.
- **Blackout-only (`█████`):** Never rewrite references. The checker returns exact spans (`start`, `end`, `text`, `kind`, `reason`, `source`); deterministic code applies `█████`.
- **Frontend stack:** React + Vite in `apps/reviewer`, served by the local Node server on `localhost`.
- **Safety:** Never touch or display real UELA data. Development, testing, and seeding target `UCL Doc School - Test` only, with `@example.com` emails. Never send `apply-automations` headers.
- **Shipping:** Land all units onto one feature branch (`feat/reference-checker`), verify end-to-end, open a single PR, and enable auto-merge (`gh pr merge --auto --squash`).

---

## Shared Contracts

### 1. Environment Variables (`.env.example`)

```env
# SurveyMonkey Apply (Apply Connect OAuth2)
SURVEY_MONKEY_BASE_URL=https://example.smapply.org
SURVEY_MONKEY_ACCESS_TOKEN=
SURVEY_MONKEY_REFRESH_TOKEN=
SURVEY_MONKEY_CLIENT_ID=
SURVEY_MONKEY_CLIENT_SECRET=
SURVEY_MONKEY_PROGRAM_NAME=UCL Doc School - Test

# Inference (Vercel AI SDK)
AI_PROVIDER=anthropic
AI_MODEL=claude-opus-5-5
ANTHROPIC_API_KEY=
MISTRAL_API_KEY=
OPENAI_API_KEY=

# Reviewer server
PORT=4327
REVIEWER_MOCK_MODE=false
REVIEWER_ADMIN_NAME=Admin
```

### 2. Core Data Types

#### `BlackoutSpan` (`packages/checker`)
```ts
export type SpanKind = 'name' | 'gendered';
export type SpanSource = 'exact-name' | 'ai';

export interface BlackoutSpan {
  id: string;
  start: number;        // 0-based UTF-16 code unit offset in original text
  end: number;          // exclusive end offset
  text: string;         // exact substring original.slice(start, end)
  kind: SpanKind;
  source: SpanSource;
  reason: string;
}
```

#### `FixtureReference` (`fixtures/references.json`)
```ts
export interface FixtureReference {
  id: string;
  applicantFirstName: string;
  applicantLastName: string;
  refereeName: string;
  category: 'name' | 'gendered' | 'both' | 'trap' | 'clean';
  notes: string;
  text: string;
  expectedBlackouts: Array<{
    text: string;
    kind: 'name' | 'gendered';
  }>;
}
```

#### Private Note Audit Marker (written to Apply as `is_private: true`)
Prefix every private note created by the app with a machine-readable JSON block so subsequent scans can skip already-handled references unless `task.updated_at` is newer:

```text
[DAY27-ANON-CHECK v1]
{"taskId":123,"questionId":"q1","taskUpdatedAt":"2026-12-08T12:00:00Z","status":"approved","approvedBy":"Admin","approvedAt":"2026-12-08T12:05:00Z","blackoutCount":2}
---
Summary of blackouts: ...
---
Original text:
<verbatim original text>
```

### 3. Reviewer HTTP API Contract (`apps/reviewer`)

Served on `http://localhost:4327` (configurable via `PORT`):

- `GET /api/health` → `{ ok: true, mode: "live" | "mock", provider: string, model: string, programName: string }`
- `POST /api/scan` → starts (or returns) a scan job `{ jobId: string }`
- `GET /api/scan/status` → `{ state: "idle" | "running" | "done" | "error", scanned: number, total: number, flagged: number, skipped: number, error?: string }`
- `GET /api/references` → `{ items: ReviewItem[] }` (flagged references awaiting review, plus counts)
- `POST /api/references/:id/approve`
  - Body: `{ spans: Array<{ start: number; end: number; text: string; kind: "name" | "gendered"; reason?: string }>, adminName?: string }`
  - Computes blacked-out text deterministically, `PATCH`es task (no `apply-automations` header), `POST`s private note with original text + audit metadata, marks item approved.
  - Returns: `{ ok: true, redactedText: string, noteId?: number | string }`
- `POST /api/references/:id/skip` → marks a flagged item as reviewed with zero changes (still records a private note with `status: "clear"` so future scans skip it).

`ReviewItem`:
```ts
export interface ReviewItem {
  id: string;                  // `${applicationId}:${taskId}:${questionId}`
  applicationId: number;
  applicationRef?: string;
  taskId: number;
  questionId: string;
  taskUpdatedAt: string;
  applicantName: string;
  refereeName?: string;
  originalText: string;
  spans: BlackoutSpan[];
  status: 'pending' | 'approved' | 'cleared';
}
```

---

## Work Units & Swarm Roster

All workers run on Neon (`gemini-4-neon-medium`, inherited from coordinator). Every authoring worker uses `workspace: "share"` and commits its changes to its own branch.

| # | Worker Name | Superthread Unit | Owned Paths (Strict) | Dependencies |
|---|---|---|---|---|
| 1 | `fixtures` | Fixtures & eval dataset | `fixtures/**` | None |
| 2 | `apply-client` | Typed SurveyMonkey Apply client | `packages/apply/**` | None |
| 3 | `checker` | Provider-agnostic checker (Vercel AI SDK) | `packages/checker/**` | Reads `fixtures/references.json` schema |
| 4 | `reviewer-server` | Reviewer Node server & scan/approve routes | `apps/reviewer/src/server/**`, `apps/reviewer/tsconfig*.json`, `apps/reviewer/package.json` | Imports `@day27/apply` & `@day27/checker` interfaces |
| 5 | `reviewer-ui` | Reviewer React + Vite frontend | `apps/reviewer/src/client/**`, `apps/reviewer/index.html`, `apps/reviewer/vite.config.ts` | Builds against HTTP API contract above |
| 6 | `ops-seeding` | Seeding script, Windows startup & CI | `scripts/**`, `.env.example`, `docs/windows-setup.md`, `.github/workflows/ci.yml` | Uses `@day27/apply` & `fixtures/references.json` |
| 7 | `verifier` | End-to-end integration verifier | Read-only (`workspace: "inherit"`) | Runs after coordinator merges worker branches |
| — | `monitor` | Stall monitor (`swarm_monitor` skill) | None (observes board only) | Spawned at swarm start |

---

## Execution Phases

1. **Bootstrap (Coordinator):** Create branch `feat/reference-checker`, commit this workflow doc, create all Superthread cards on the `day27` board.
2. **Wave 1 (Parallel):** Launch `fixtures`, `apply-client`, `checker`, `reviewer-ui`, and `monitor`.
3. **Wave 2 (Parallel after Wave 1 contracts land):** Merge Wave 1 branches into `feat/reference-checker`, then launch `reviewer-server` and `ops-seeding` (with `packages/apply`, `packages/checker`, and `fixtures` already on disk so `pnpm install` and imports resolve cleanly).
4. **Wave 3 (Integration & Verification):** Merge Wave 2 branches into `feat/reference-checker`, run `pnpm install`, then trigger `verifier` to run typecheck, unit tests, fixture evals, build, mock-mode smoke test (and live test if `.env` is present).
5. **Ship:** Fix any verifier findings via the owning worker, push `feat/reference-checker`, open a single PR with `gh pr create`, enable `gh pr merge --auto --squash`, and watch CI until green. Update Superthread cards as units complete.
