# Architecture plan

The plan for Day 27's reference checker, as of Tuesday 8 December 2026. It builds on the API research in [`surveymonkey-apply-api.md`](surveymonkey-apply-api.md). The team's settled choices are listed in "Decided" in `AGENTS.md`.

## In one line

An app that runs entirely on one laptop. It reads references from SurveyMonkey Apply, asks Claude where the applicant's name or gendered wording appears, lets an admin accept or edit each blackout, and writes the blacked-out reference back to Apply. There's no server and no database: Apply holds the record.

```
 SurveyMonkey Apply  ──read──►  reviewer app on the laptop  ──reference text──►  Claude API
 (UELA program)                 (localhost, in the browser)                      (what to black out)
        ▲                                   │
        └──────── write back ◄──── admin accepts / edits / rejects
```

## Decided so far

- **Runs on the laptop, not hosted.** Nothing runs on 40 for 40's servers, and no data is stored on our side.
- **Model:** Claude (`claude-opus-5-5`) on our own Anthropic API credits.
- **UCL is OK** with reference text going to Claude.
- **Fix style: black out** (`█████`). No gender-neutral rewording.
- **What gets blacked out:** the applicant's name, and gendered words about the applicant ("she", "his"). Most other kinds of identifying detail are out of scope.
- **Leave UCL's Apply setup alone.** No new custom fields, statuses or automations.
- **Nobody gets contacted.** No emails to referees or applicants, no Apply automations, no reopening stages.
- **Credentials:** admin OAuth2 credentials are in the repo's GitHub secrets (`SURVEY_MONKEY_ACCESS_TOKEN`, `SURVEY_MONKEY_CLIENT_ID`, `SURVEY_MONKEY_CLIENT_SECRET`, `SURVEY_MONKEY_REFRESH_TOKEN`).
- **Test program:** `UCL Doc School - Test` in Apply, for development and demos.

## The flow

### 1. Scan (a "Scan" button, run whenever the admin opens the app)

1. List the program's applications (`GET /api/applications/?program=<id>`, about 16 pages of 100).
2. For each one, get the tasks (`GET /api/applications/{id}/tasks/`). The reference text isn't in the referee task's `data` (that's empty). It's in a second entry in the same list, with the same task id and a `recommendations` array: take `recommendations[*].data.<reference field>.response` where `status` is 3. The reference field is `OTyPbJnihC` in UELA and `DTH7sv69Iu` in Test, so it's a setting. Details in [`uela-data-shape.md`](uela-data-shape.md).
3. Skip references already handled: the app's private note on the application records when it last checked and what it did, and a reference only needs checking again if `updated_at` is newer.
4. Check the text:
   - **Name match:** an exact search for the applicant's first name and surname (already on each application in the list, as `applicant.first_name` and `applicant.last_name`). It's free, close to certain, and ignores words that just contain the name.
   - **Claude:** structured output listing each word or phrase to black out, why (name or gendered wording), and its exact position. It never rewrites the reference. Code applies the blackout, so nothing else in the text can change.
5. The backlog of about 1,600 on the first run can go through Claude's batch API (half price, usually back within the hour). After that, each scan only handles new or changed references.

### 2. Review (a page in the browser at `localhost`)

- A list of references with something to black out.
- Each reference shows the proposed blackouts highlighted in the text.
- One key to accept, edit or reject each one, and "accept all name matches" in one click.

### 3. Write back (on approve)

> **Not proven yet.** Reading the reference goes through an undocumented `recommendations` entry, and nothing documented writes to it. Test the write on the Test program first. If it can't be done, the app still finds the problems and the admin pastes the blacked-out text into Apply by hand.

1. `PATCH /api/applications/{id}/tasks/{task_id}/` with the blacked-out text. No `apply-automations` header, so Apply sends no emails.
2. Add a private note (`POST /api/applications/{application_id}/notes/`, `is_private: true`) with the original text, what was blacked out, who approved it and when. That note is the version history, the rollback and how the app knows a reference is done. Admins can see private notes, reviewers can't.

## What lives where

| Thing | Where |
| --- | --- |
| References, applicants, history, original text | SurveyMonkey Apply (private notes) |
| Apply credentials and Anthropic API key | A gitignored `.env` on the laptop. GitHub secrets can't be read back, so whoever holds the values sets this up once |
| Apply refresh token (it changes on every refresh) | Written back to the laptop's `.env` by the app |
| Who's allowed in | Whoever can log in to the laptop. A WorkOS sign-in isn't needed for a local app |

Use a separate Anthropic API key just for this laptop, with a spending limit, so it can be switched off without touching anything else.

## Code layout (pnpm workspace)

- **`packages/apply`:** a typed client for Apply, generated from https://smapply.org/api/openapi.yaml.
- **`packages/checker`:** the name match and the Claude call. Pure functions, tested against fake references.
- **`apps/reviewer`:** a small Node server for the review page, plus the scan and approve routes.
- **`apps/landing`:** the public Day 27 page, unchanged.
- **Later, not today:** a SurveyMonkey Apply MCP server on top of the same packages, and the option to use other models.

## Running it on Windows

The laptop runs Windows. Node.js and pnpm run natively in PowerShell, so the app doesn't need a Unix shell. What's still open is how it gets onto a managed UCL laptop:

1. **Node.js installed by UCL IT** (or already there), then `pnpm install` and `pnpm start` in PowerShell.
2. **A portable folder:** a Node.js zip, the built app and a `start.cmd` to double-click. No installer and no admin rights, as long as UCL's device policy lets programs run from the user's own folders.
3. **A single `.exe`:** the app packed into one file with Node's single executable feature. It's easy to hand over, but an unsigned `.exe` may get blocked by Windows.

Check `node -v` and whether a portable Node runs on the actual laptop before picking.

Elizabeth's step-by-step check is on the Superthread card [Windows check: can Elizabeth's laptop run the reference checker?](https://app.superthread.com/40for40/card-532-windows-check-can-elizabeths-laptop-run-the-reference-checker) on the day27 board.

## Building it live on stream

Twitch is public, so **real references never go on screen**. Build and demo against `UCL Doc School - Test`, filled with fake applicants and references in the same shape as the real UELA ones. Copy the structure of the real program, never its content. Real UELA data stays on the admissions team's screens only.

## Development data

### Read-only look at the real UELA program

- **One script, kept out of the repo,** using an Apply client that refuses anything other than `GET`. It never refreshes the token either: refreshing changes the refresh token, and only the laptop should hold the current one.
- **It reads:**
  - programs (to find the UELA and Test ids)
  - UELA's stages and task definitions (`GET /api/tasks/?program=<id>`)
  - a handful of applications and their tasks
- **It prints only the shape:** task names and types, the question ids in each referee task, whether each answer is text, HTML or a file, text lengths, and counts (applications, completed references, file uploads). Answer text is replaced with its length, so no real reference or name ends up in a terminal, a transcript or the repo.
- **The output goes in `docs/uela-data-shape.md`:** question ids, task names and counts only.

### Fake data in the Test program

- **What the API can't do:** it can't create forms, questions or tasks. `UCL Doc School - Test` already has a referee task (`2023267`), but with three fields instead of UELA's seven, and the reference is `DTH7sv69Iu` "Your reference". That's enough for the checker, which only reads one field, as long as the field id is a setting.
- **The Test program isn't taking applications.** Its close date now matches UELA's, but it has never been launched, and Apply still refuses new applications. See [`uela-data-shape.md`](uela-data-shape.md).
- **Referee answers come from the referee.** Apply emails each referee a link to the form. So unless the `PATCH` below works, filling fake references means using referee addresses the team can open, not `@example.com`.
- **What the seeding script creates:** fake applicants (`POST /api/users/`) and their applications (`POST /api/applications/`). Its client refuses to write to any program except Test.
- **Fake applicants get `@example.com` emails.** That's a domain reserved for examples, so any email Apply sends on its own goes nowhere.
- **Filling the fake references uses the same write the real app needs:** `PATCH` on the referee task. If that works on Test, the main unknown is settled. If it doesn't, the fallback is to submit the fake references through Apply's referee link.
- **The fake references live in the repo as fixtures** ([`fixtures/references.json`](../fixtures/references.json), 24 references, described in [`fixtures/README.md`](../fixtures/README.md)), each with the blackouts it should get. That makes them the checker's test set too. They include:
  - the applicant's name
  - gendered words about the applicant
  - traps that shouldn't be blacked out: "his group" about the supervisor, a name inside a longer word, the referee's own name
  - plenty of clean references

## Still to find out

Answered on 8 December: what a real UELA reference looks like in the data ([`uela-data-shape.md`](uela-data-shape.md)), the site address (`https://ucl.smapply.io`, as `SURVEY_MONKEY_BASE_URL`), and whether Test has a referee task (it does, set up differently).

1. **That the write works:** changing a referee's answer in the Test program, by `PATCH` on the task or some other route, and what the referee sees afterwards. This decides between "write back" and "flag only".
2. **Whether the admin account can seed Test:** the "Add users" and "Create Applications" permissions.
3. **How Node gets onto the laptop:** Elizabeth's Windows check.
4. **Test set:** last round's roughly 115 flagged references, with names removed, to measure how much the checker catches and how often it's wrong.
