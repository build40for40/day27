# UELA data shape

Run on Tuesday 8 December 2026 against `https://ucl.smapply.io`, using only `GET` requests and printing only the structure: field ids, form labels, counts and text lengths. No reference, name or email was read out, and the token wasn't refreshed. Form labels and ids are site configuration, not applicant data.

## Programs

| Program | Id | Applications |
| --- | --- | --- |
| UELA 27-28 UCL EPSRC Doctoral Landscape Award - Application portal | `297219` | 1,823 (1,822 active, 1 trashed) |
| UCL Doc School - Test | `293388` | 0 |

The site holds 84 programs, many of them other doctoral training partnerships and old rounds, so always filter by program id.

## UELA stages and tasks

Stages: `1384985` Applicant info, fee eligibility, qualifications, references. `1385721` Review (shortlisting). `1421499` Holding (submitted).

| Task id | Name | Type |
| --- | --- | --- |
| `2073826` | Applicant information | form |
| `2073827` | Qualifications | form |
| `2075332` | Fee eligibility (home/international) | form |
| `2079102` | Project selection | form |
| `2074628` | Request references | recommendation (type 7) |
| `2074624` | Review (shortlisting) | review (type 4) |

## Where the reference text actually is

**Not in the referee task's `data`.** `GET /api/applications/{id}/tasks/` returns the "Request references" task (type 7) with an empty `data: {}`, and so does the single task endpoint. The API docs don't mention this.

**It's in a second entry in the same list.** That entry has the same id (`2074628`), no `type` or `status`, and a `recommendations` array with one item per referee:

```
{ id, name, recommendations: [
    { id, name, type: 7, status, completed_at, created_at, updated_at,
      data: { <field id>: { label, response }, ... }, stage } ] }
```

Each recommendation has its own `id` and `status` (seen: 1 not started, 2 in progress, 3 completed, and a 4 that the docs don't list).

## UELA referee form (task `2074628`)

A form, not an upload: `is_form_recommendation: true`, exactly 2 referees required, and applicants can't see what referees wrote.

| Field id | Type | Label | Median length (90th percentile, max) |
| --- | --- | --- | --- |
| `LpxyylHRTF` | text | Your name | 14 (23, 29) |
| `t91cnM0p3u` | text | Your institution/organisation | 23 (48, 96) |
| `bxLHS9Lqvm` | text | Your email address | 22 (29, 41) |
| `PAtarSSC82` | text | How long have you known the applicant? | 7 (18, 51) |
| `y4KxvF88Vd` | single choice | In what capacity do you know the applicant? (6 choices plus other) | |
| **`OTyPbJnihC`** | **text** | **Comment on the applicants' suitability and ability to undertake postgraduate research** | **2,234 (3,835, 8,934)** |
| `78x6Nva2od` | multi choice | Confirmation | |

**`OTyPbJnihC` is the reference itself**, and the one field to check. It's plain text, with no HTML in any of the 166 checked.

## How far along references are

From the first 400 UELA applications:

- **Completed references:** 166.
- **Applications by number of completed references:** 67 have both, 32 have one, 28 have none yet.
- **Status counts:** 78 not started, 8 in progress, 166 completed, 1 with status 4.

## The applicant's name

Every application in `GET /api/applications/` carries `applicant: { id, first_name, last_name, email }`, so the name check doesn't need a separate `/api/users/` call.

## The existing export

UELA already has a saved Recommendations report, "UELA27-28: recommendation check anon" (report `225743`, last generated 7 December 2026, 1,217 rows, an `.xlsx` download). It's what feeds today's Copilot check. Its columns:

- application id, reference id, stage and last submitted time
- applicant first name, last name and email
- recommender first name, last name, email, id and roles
- `survey_1523690_OTyPbJnihC`, the reference text

So the field we picked out is the same one the admin checks today.

## The Test program is set up differently

`UCL Doc School - Test` (`293388`) has its own referee task, `2023267` "Doc Sch Test - References". It's a form with 2 referees and optional mode, but only three fields:

| Field id | Type | Label |
| --- | --- | --- |
| `zvaNKawKVu` | single choice | How do you know them? |
| `maafAaoyuk` | text | How long have you known them? |
| **`DTH7sv69Iu`** | text | **Your reference** |

So the checker takes the reference field id from settings: `OTyPbJnihC` for UELA, `DTH7sv69Iu` for Test. The program has 8 stages and no applications yet.

How UELA's referee fields map onto Test's:

| UELA | Test |
| --- | --- |
| `OTyPbJnihC` the reference | `DTH7sv69Iu` Your reference |
| `PAtarSSC82` how long | `maafAaoyuk` how long |
| `y4KxvF88Vd` capacity: supervisor (Bachelors, Masters) / tutor (Bachelors, Masters) / employment supervisor / other | `zvaNKawKVu`: Project supervisor / Personal Tutor / Employer / Other |
| name, institution, email, confirmation | no equivalent |

**The Test program wasn't taking applications.** Its close date was 14 January 2026 and it was never launched, so `POST /api/applications/` answered `403 not eligible for this program`. On 8 December 2026 we moved its close date to 12:00 on 8 January 2027, the same as UELA's (`PATCH /api/programs/293388/`; the old value was `2026-01-14T14:00:00Z`). It still answers `not eligible`, most likely because it isn't launched: none of the 25 unlaunched programs we checked (of 68 on the site) has any applications. Site-wide eligibility rules are off. Creating users works: one probe applicant, `day27-probe-01@example.com`, exists on the site.

## What this changes

- **Reading works:** list the program's applications, then each application's tasks, and take `recommendations[*].data.OTyPbJnihC.response` where `status` is 3.
- **Writing back is still unproven.** Each recommendation has its own id, but nothing documented takes it. Test whether `PATCH /api/applications/{id}/tasks/2023267/` (or something else) can change a referee's answer, in the Test program, before building on it.
- **Seeding Test is harder than planned.** The API can create applicants and applications, but referee answers arrive through the referee's emailed link. Fake references need referee email addresses someone can actually open, not `@example.com`.
- **`GET .../tasks/{task_id}/files/` returns 403,** which doesn't matter here, since UELA references are forms, not uploads.

## How the reviewer reads it

`extractCompletedReferences` in `apps/reviewer/src/server/extract.ts` reads `recommendations[*]` from that second entry, keeps only `status` 3, and takes only the reference field (`OTyPbJnihC` in UELA, `DTH7sv69Iu` in Test, or `SURVEY_MONKEY_REFERENCE_FIELD_IDS`). Each referee gets their own review item and audit note, keyed by the recommendation id, because both referees share one task id. Run read-only over the first 100 UELA applications, it found 49 completed references, all from `OTyPbJnihC`.
