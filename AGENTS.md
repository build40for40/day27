# Day 27

Day 27 of 40 for 40, built live on Twitch on Tuesday 8 December 2026. Work is tracked on the Superthread `day27` board.

- **Form factor:** TBC.
- **Live at:** https://build40for40.com/day27/.
- **Licence:** MIT (`LICENSE`).

Shared 40 for 40 context, services and rules live in `../AGENTS.md`.

**Brand:** the reference checker is called **Clara**. Read [`brand/brand.json`](brand/brand.json) before building any UI or writing anything users will see, and use the CSS variables in [`brand/tokens.css`](brand/tokens.css).

## Layout

A pnpm workspace, so the day can add artifacts without restructuring.

- `apps/landing`: the landing page. Plain HTML in `public/day27/`, served as static assets by a Cloudflare Worker named `day27`. The folder is named after the URL path so the files match it.
- `apps/`, `workers/` and `packages/`: where the day's other apps, Workers and shared code go.

`pnpm-workspace.yaml` lists the packages, the only lockfile is the root `pnpm-lock.yaml`, and the pnpm version is pinned in the root `package.json`. Run `pnpm install` from the root and `pnpm --filter <package> add <dep>` to add a dependency. Never npm or yarn, and never a `package-lock.json`. A new dependency with an install script needs an entry under `allowBuilds` in `pnpm-workspace.yaml`.

## Commands

- `pnpm dev`: the landing page at http://localhost:8787/day27/.
- `pnpm run deploy`: deploy the landing page as the `40for40` wrangler profile. CI does this on every push to `main`.
- Run wrangler as `pnpm --filter landing wrangler <args>`, never `npx wrangler`.

## CI and CD

`.github/workflows/ci.yml` runs on every PR and every push to `main`. PRs get a preview link in a comment once the Worker exists, which is after the first deploy. Pushes to `main` deploy the landing page. Deploys use the `CLOUDFLARE_API_TOKEN` organisation secret.

## The problem

A university PhD application pipeline (~1,000+ applications per year, ~1,600 already this year before the deadline) built on SurveyMonkey Apply is not reliably anonymized before reaching three independent academic reviewers. Transcripts (typed tables of marks), personal essays (pasted text), and references all need to be free of personal data to avoid reviewer bias. The main bottleneck is references: despite instructions telling referees to anonymize and use gender-neutral wording, roughly 150 of 1,600 applications are expected to contain applicant names or gendered language, and fixing them currently requires manual CSV exports, a Copilot check, visual false-positive filtering, mail merges, and one-by-one reopening or editing inside SurveyMonkey Apply.

## Target program

The SurveyMonkey Apply program we're solving for today is **UELA 27-28 UCL EPSRC Doctoral Landscape Award - Application portal**.

## What we're building

TBC. Exploring a SurveyMonkey Apply API integration paired with an automated AI anonymization check (using Claude, see Decided) so admins can catch and resolve unanonymized references without leaving SurveyMonkey Apply or relying on a single person's manual workflow.

The architecture is in [`docs/architecture.md`](docs/architecture.md): a local app on one Windows laptop, with no server and no database. It scans references, Claude suggests what to black out, an admin approves each change, and the blacked-out reference is written back to Apply with a private note holding the original.

## From the brief and plan

Context from Superthread page 207 (`Day 27 - plan & brief`):

### Context and current systems

- **Scale:** ~1,000 applications in a typical year; ~1,600 already this year ahead of the deadline. Three funders run different programs, with one program receiving the bulk of applications.
- **Review process:** Anonymized applications go to three academics who judge independently. Data does not need to be anonymized at the start or end of the process; admins benefit from knowing who submitted what.
- **Platform:** Recently adopted SurveyMonkey Apply across teams and programs (replacing a fragile patchwork including R scripts maintained by someone who left). Admins use its dashboard and academic reviewers have logins to review directly in Apply. Other programs use a custom web page with no back-end access or manually redact PDFs.
- **Current anonymization workflow:**
  - Admin exports dated CSVs from Apply (containing application IDs, text, and recommendations).
  - A Copilot prompt checks references for applicant names and surnames, followed by a visual pass to drop false positives (e.g. words containing a surname).
  - Flagged references (~115 in the last pass) go onto a warnings sheet for a Power Automate flow that emails referees asking them to resubmit.
  - Only references are checked today; the application form avoids asking for names (though nothing enforces it), transcripts are typed marks tables for relevant modules, and essays are pasted as plain text.

### Pain points

- **Manual fixes:** Candidates cannot edit references. Once submitted, the admin must manually reopen the application or edit references one by one in Apply.
- **Single point of failure:** The administrator is away during the final week before the deadline and nobody else knows the workflow.
- **Deadline pressure and fairness:** Last-minute emails leave little time to fix references and risk penalizing applicants for a referee's mistake. Panels vary, and some weigh references heavily, where names and gender can bias reviewers.
- **Platform gaps:** SurveyMonkey Apply has no built-in text scanning (only flags and logic gates) and no clear review status to mark references as checked or move applications between stages.

### Ideas and alternatives discussed

- **Stay inside SurveyMonkey Apply:** Strongly preferred over the older offline route (exporting, post-processing with Python, generating PDFs, and sharing via SharePoint), because reviewers already work in Apply and it reduces load on one person.
- **Automated AI anonymization:** Detect names and gendered language automatically, optionally giving the referee or candidate a window to review changes before submission, or sending candidates a soft notification (e.g. error count) without exposing what the referee wrote.
- **Admin review view:** A simple interface flagging problem references with clear actions (e.g. green/red buttons to approve a fix or email the referee).

### Tooling and data constraints

- **Models and compliance:** The organization has an approved Copilot (usable for sensitive data after a risk assessment). Some team members prefer Mistral (GDPR-friendly and university-oriented, though not yet used by the team). A swappable, model-agnostic inference API was suggested.
- **Data sensitivity:** Relatively low; references mostly describe lab experience and skills.
- **Platform lock-in:** The team is unlikely to leave SurveyMonkey Apply for bureaucratic and training reasons.

### Open questions

- Does the organization's SurveyMonkey Apply plan include API access, and who generates credentials?
- Is it acceptable to rewrite/anonymize references automatically, or only to flag them and ask referees to resubmit? How important is looping in referees or candidates?
- How should checked status and stage transitions be represented inside Apply?
- Has the risk assessment for Mistral (or Copilot) been signed off?
- Beyond names and gender, should references hide anything that hints at ethnicity, race, nationality or religion? Clara leaves it to the admin for now.

### Next steps

- Research the SurveyMonkey Apply API: done. See [`docs/surveymonkey-apply-api.md`](docs/surveymonkey-apply-api.md), also on Superthread page 209 (`Day 27 - SurveyMonkey Apply API research`). In short: the API reads referee answers and writes fixes back (rewrite the reference, reopen the stage, set a custom-field status, add a private note). There are no webhooks, and the official spec is https://smapply.org/api/openapi.yaml.
- Prototype pulling data via the API and running an AI anonymization check with Claude.

## Decided

Don't record architecture, design or tech choices here until the team has made them.

- **Model: Claude, on our own Anthropic API credits** (decided 8 December 2026), instead of Mistral or UCL's Copilot. The key is the `ANTHROPIC_API_KEY` organisation secret, which already reaches this repo. Supporting other models (Mistral, Copilot) is a stretch goal for later, not part of today's build.
- **Runs locally on the admin's laptop** (Windows), not hosted. No server, no database. Apply holds the record.
- **UCL is OK** with reference text going to Claude.
- **Black out, don't reword:** the applicant's name and gendered words about the applicant get `█████`. Most other identifying details are out of scope. Clara never rewords anything itself, but the admin can edit the whole reference by hand with the pencil (rework a sentence so a name or "her" isn't needed), trusting their judgement. What they write goes to Apply, and the private note keeps the original (8 December 2026).
- **Ethnicity, race and nationality are left in** (8 December 2026): Clara only flags names and gendered words. Telling "this student is from Nigeria" (hide) from "graduated from the University of Nigeria" (keep) is a judgement call, so the admin highlights anything like that by hand. Whether more should be hidden is UCL's call, not ours.
- **Send all at once** (8 December 2026): one button blacks out every suggestion the admin hasn't kept and sends every reference to Apply, one after another, after a confirm step.
- **Leave UCL's Apply configuration alone:** no new custom fields, statuses or automations. The app records what it did in private, admin-only notes.
- **Contact nobody:** no emails to referees or applicants, and no Apply automations.
- **Credentials:** admin OAuth2 credentials are GitHub repo secrets (`SURVEY_MONKEY_ACCESS_TOKEN`, `SURVEY_MONKEY_CLIENT_ID`, `SURVEY_MONKEY_CLIENT_SECRET`, `SURVEY_MONKEY_REFRESH_TOKEN`).
- **Develop and demo against `UCL Doc School - Test`,** never the real UELA program, and never show real references on stream.
- **Look and feel: no UCL colours or design** (Elizabeth, 8 December 2026), so nobody nitpicks where we get UCL's brand wrong. The tool has its own identity, and Elizabeth loves [Granola](https://www.granola.ai) as the reference: calm writing in a serif with personality, warm earthy colours, and textured, energetic backgrounds.
- **Name: Clara** (8 December 2026), from the Latin for "clear". The idea is clarity, not policing: reviewers read the work, not the person, because names give away more than gender (ethnicity, nationality too). The skin is a sharp-eyed editor with a hand-drawn fountain pen as the mark (drawn with Gemini, 8 December 2026), in clay and ink, with Fern green for the admin's decisions (picked 8 December 2026 over plain ink, which read as one brown page). Everything else is in [`brand/brand.json`](brand/brand.json).
