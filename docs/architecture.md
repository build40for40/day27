# Architecture plan

The plan for Day 27's reference checker, as of Tuesday 8 December 2026. It builds on the API research in [`surveymonkey-apply-api.md`](surveymonkey-apply-api.md). It's a plan, not a decision: the team's settled choices go in "Decided" in `AGENTS.md`.

## In one line

A Cloudflare Worker behind a sign-in reads references from SurveyMonkey Apply, asks Claude what to fix, lets an admin accept or edit each suggestion, and writes the result back to Apply. There's no database: Apply holds every bit of state.

```
 SurveyMonkey Apply  ──read──►  day27 Worker  ──reference text──►  Claude API
 (UELA program)                 (sign-in, no DB,                   (suggested fixes)
        ▲                        daily scan)
        │                            │
        └──── write back ◄─── admin accepts / edits / rejects in the browser
```

## Why this shape

- **UCL runs Windows, and staff can't install software.** A local `pnpm dev` app or an unsigned `.exe` won't get past IT, so it has to be a web page they open in a browser.
- **No database:** Apply is already where admins work and where access is controlled, so it holds the status, history and original text. Reference text passes through the Worker but is never stored.
- **Hosted on our side:** our Anthropic key never sits on a UCL machine, and a daily scheduled scan keeps things moving while the admin is away in the last week before the deadline.
- **Middle case:** the AI only suggests changes, and a person on the admissions team approves every one before it touches Apply.

## The flow

### 1. Scan (daily on a schedule, plus a "Scan now" button)

1. List the program's applications (`GET /api/applications/?program=<id>`, about 16 pages of 100).
2. For each one, get the tasks (`GET /api/applications/{id}/tasks/`) and keep completed recommendation tasks (`type: 7`, `status: 3`).
3. Skip any reference not changed since it was last checked: compare the task's `updated_at` with the "last checked" time saved in Apply.
4. Check the text:
   - **Name match:** an exact search for the applicant's first name and surname (from `GET /api/users/{id}/`). It's free, close to certain, and ignores words that just contain the name.
   - **Claude:** `claude-opus-5-5`, returning structured output. It lists each passage to change, with a category, a reason and a suggested replacement. It never rewrites the whole reference.
5. Save the result to Apply: set the "Reference check" field to Flagged or Clear, and add a private note listing the suggestions.

Three kinds of flag:

| Category | Example | How it's reviewed |
| --- | --- | --- |
| Name | "Alex has been in my lab since 2023" | Close to certain, so it can be accepted in bulk |
| Gendered wording | "she is", "his thesis" (about the applicant, not the supervisor) | Quick look |
| Identifying context | A famous paper title, a gold medal | A person decides. Some references can never be fully anonymised |

### 2. Review (the admin's page)

- A list of every application marked Flagged.
- Each reference shows the suggested changes highlighted in the text.
- One key to accept, edit or reject each change, and "accept all name matches" in one click.
- The fix style is set per program: black out (`█████`) or gender-neutral wording ("the candidate", "they").

### 3. Write back (on approve)

1. `PATCH /api/applications/{id}/tasks/{task_id}/` with the fixed text.
2. Set "Reference check" to Fixed with `PATCH /api/applications/{id}/` (`custom_fields`).
3. Add a private note (`is_private: true`) recording the original text, what changed, who approved it and when. That note is the version history and the rollback.
4. If the referee or applicant should fix it themselves instead, the alternative is to reopen the stage (`PATCH /api/applications/{id}/stages/{stage_id}/`, `state: 1`) and let Apply's own automations send the email (`apply-automations: full`).

## What lives where

| Thing | Where |
| --- | --- |
| References, applicants, review status, history, original text | SurveyMonkey Apply (custom field and private notes) |
| Apply access token, client id and secret, Anthropic API key | Worker secrets |
| Apply refresh token (it changes on every refresh) | One key-value entry in Cloudflare KV. No applicant data goes there |
| Who's allowed in | Cloudflare Access (an allowlist of named UCL emails, with a one-time code) or our shared WorkOS AuthKit |
| Logs | Request content is never logged |

## Code layout (pnpm workspace)

- **`packages/apply`:** a typed client for Apply, generated from https://smapply.org/api/openapi.yaml.
- **`packages/checker`:** the name match and the Claude call. Pure functions, tested against fake references.
- **`apps/reviewer`:** the Worker. It serves the review page, exposes the scan and approve routes, and runs the daily scan.
- **`apps/landing`:** the public Day 27 page, unchanged.
- **Later, not today:** a SurveyMonkey Apply MCP server on top of the same packages, and the option to use other models.

## Building it live on stream

Twitch is public, so **real references never go on screen**. Build and demo against a test program in Apply filled with fake applicants and references (the API can create users and applications), or with fixtures in the repo. Real UELA data stays on the admissions team's screens only.

## Before it goes live

1. **API credentials:** Ben is getting them. They belong to one admin's account, so pick an account the whole team can rely on.
2. **Test the two writes on the test program:** that rewriting works on a referee's task the same way it does on an applicant's form, and what the referee sees afterwards.
3. **Ask UCL:** is it OK for reference text to pass through our Worker to Claude, with nothing stored?
4. **Ask Elizabeth:** black out or gender-neutral for UELA? What else counts as identifying (institution, supervisor, paper titles)?
5. **Test set:** last round's roughly 115 flagged references, with names removed, to measure how much the checker catches and how often it's wrong.
