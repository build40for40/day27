# SurveyMonkey Apply API research

Researched on Tuesday 8 December 2026 for Day 27: checking that referees anonymise their references to PhD studentship applications. The meeting notes are on the Superthread page "Day 27 - plan & brief".

## Verdict

The API can read everything we need and write every fix back. We can pull each referee's answers, check them, then do any of the following inside Apply:

- rewrite the reference
- reopen the application
- set a review status
- leave a private note saying what failed and why

We don't need an external database for the core loop. The only blockers are on UCL's side: whether their plan includes the API, who generates the credentials, and the risk assessment for the model.

## Where the docs are

- The docs page is https://smapply.org/api/documentation/. It's a JavaScript app that only renders in a browser.
- The real spec sits behind it as OpenAPI 3: https://smapply.org/api/openapi.yaml. It covers 59 paths.
- Each Apply site has its own host, for example `https://<site>.smapply.org/api/...`.
- The product is called **Apply Connect**.
- Tray.ai's connector docs quote different paths (`api.surveymonkey.com/v3/apply/...`). Ignore them and go by the spec.
- The regular SurveyMonkey surveys API (`api.surveymonkey.com/v3`) is a different product. Its limits and MCP servers don't apply here.

## Auth

- **OAuth2, but simplified.** An Apply admin opens Integrations Hub, then Apply Connect, then clicks Generate Credentials. That gives an access token, a refresh token, a client id and a client secret. The secret is shown only once.
- **Credentials belong to one admin's account.** They see only the programs that admin can see.
- **Permissions:** most calls need the admin's "View Applications" permission. Updating an application needs "Application Create", and reports need "Reports".
- **Tokens:** access tokens last 30 days. `POST /api/o/token/` with `grant_type=refresh_token` returns a new pair, and the refresh token changes every time, so store the new one. Revoke with `POST /api/o/revoke_token/`.
- **Every request** sends `Authorization: Bearer <access_token>`.
- **Audit:** `GET /api/log/` lists every API call. Useful for an audit trail.

## Reading

| What | Endpoint | Notes |
| --- | --- | --- |
| Applications | `GET /api/applications/` | Filter by `program`, `current_stage`, `applicant`, `created_at`, `reference_id`. Paginated with `page` and `per_page` |
| One application | `GET /api/applications/{id}/` | Includes the applicant, stage, state, `custom_fields` and scores |
| Applicant's name | `GET /api/users/{id}/` | Needed for the name check |
| Tasks and answers | `GET /api/applications/{id}/tasks/` | Returns "all applicant and recommender tasks for an application and the responses for those tasks" |
| One task | `GET /api/applications/{id}/tasks/{task_id}/` | |
| Uploaded file | `GET /api/applications/{id}/tasks/{task_id}/files/{file_id}/` | Raw bytes |
| Stage records | `GET /api/applications/{id}/stages/` | Submitted, reopened, task completion |
| Notes | `GET /api/applications/{application_id}/notes/` | Admin and reviewer notes |
| Bulk export | `POST /api/reports/`, then `/api/reportsjobs/`, then `GET /api/reports/{id}/download/` | `source: 2` is a Recommendations report. It needs a program, and its columns include `recommender.first_name`, `recommender.last_name` and `recommender.email` |
| Change feed | `GET /api/activity/` | The admin Activity Log, filterable by `program`, `application`, `category`, `created_at` |

Task `type` codes: `1` fill out a form, `2` attach file, `5` external task, `7` **get a recommendation**, `10` payment, `20` charity check. Task `status` codes: `1` not started, `2` in progress, `3` completed.

A recommendation task's `data` holds form answers keyed by question id. If the referee uploaded a file, it holds a `files` list instead (`id`, `filename`, `size`, `url`). According to the brief, UCL's references are typed text, so we shouldn't need OCR.

## Writing

| What | Endpoint | What it does for us |
| --- | --- | --- |
| Rewrite a reference | `PATCH /api/applications/{id}/tasks/{task_id}/` with `{"data": {"<question_id>": "<new text>"}, "status": 3}` | Pushes the anonymised text back. This replaces fixing references one by one |
| Reopen or resubmit | `PATCH /api/applications/{id}/stages/{stage_id}/` with `state` `1` (reopened) or `0` (submitted), or a new `status` id | Replaces reopening by hand. Only works on the stage the application is in now |
| Review status | `POST /api/customfields/` (once, `target: application`, `admin_only: true`, dropdown), then `PATCH /api/applications/{id}/` with `custom_fields` | Something like "Reference check: Flagged / Fixed / Clear" that admins can filter on |
| Private note | `POST /api/applications/{application_id}/notes/` with `{"content": "...", "is_private": true}` | Where and why a reference failed, visible to admins only. It can also keep the original text as an audit trail |
| Replace a file | `DELETE` then `POST` on `/api/applications/{id}/tasks/{task_id}/files/` | Only if a reference turns out to be a PDF |
| Apply's own emails | Send header `apply-automations: full` on task or stage PATCH | Fires "Task has been edited after completion", "Application has changed status" and similar automations, so Apply emails the referee or applicant from UCL's own site |

Also writable, but not needed here: applications, users, organisations, teams, assignments.

## Limits and gaps

- **No webhooks.** To spot new references, poll `GET /api/activity/` or `GET /api/applications/?program=...` on a schedule.
- **Rate limits aren't published.** The spec only says over-limit calls get a `429`. Back off and retry. Volume is small anyway: about 1,600 applications with 2 or 3 references each is a few thousand calls per run.
- **Plan tier isn't confirmed.** An older Apply price sheet lists "Integrations and Apply Connect API" across Pro, Enterprise and Enterprise Plus. UCL should check that Apply Connect appears in their Integrations Hub.
- **Two writes to test on a sandbox first.** The spec doesn't promise that a task PATCH works on a recommender's task (type 7) the same way as on an applicant's form, or what the referee sees afterwards. Check both before relying on them.
- **No existing MCP server.** The SurveyMonkey MCP servers from Workato, Zapier and others wrap the surveys API, not Apply.

## What this means for the build

> Replaced by [`architecture.md`](architecture.md). Since this was written, UCL decided: black out instead of rewording, no custom fields, no reopening, and nobody gets contacted. The first ideas are kept below for the record.

The loop can live entirely in Apply:

1. Poll for new or changed recommendation tasks in the program.
2. Check each one. First, an exact match on the applicant's first and surname, which handles words that merely contain the name. Then Claude (decided on the day, on our own API credits; other models are a later stretch goal) for gendered wording, with a suggested neutral rewrite.
3. An admin approves or rejects each suggestion in a small view: green writes it back, red emails the referee.
4. Write back:
   - set the review status custom field
   - add a private note with what changed and why (plus the original text)
   - PATCH the task with the fixed text, or reopen the stage so the referee can fix it themselves

We could expose this as a small SurveyMonkey Apply MCP server generated from the spec, but keep its tools narrow: read applications and tasks, propose a fix, and write only after an admin approves. Reference text comes from outside UCL, so a tool that writes on its own is open to prompt injection hidden in a letter.

## Questions for UCL

1. Does their Apply site have Apply Connect, and which admin will generate the credentials?
2. Are references form answers only, or do some referees upload files?
3. Is it acceptable for us to rewrite a reference, or only to flag it and ask the referee to resubmit?
4. Can we use last round's roughly 115 flagged references, with names removed, as a test set?
5. Is UCL happy for reference text to go to Claude (Anthropic API) on 40 for 40's account?
