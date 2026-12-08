# Windows Laptop Setup Guide

This guide walks you through running the **SurveyMonkey Apply Reference Anonymiser** locally on a Windows laptop.

The app runs completely on your laptop — there is no external server and no separate database. It reads references from SurveyMonkey Apply, highlights the applicant's name and gendered wording for you to review, and writes approved blackouts (`█████`) back to Apply along with a private admin-only note containing the original text. **Nobody (neither referees nor applicants) is emailed.**

---

## 1. Check whether Node.js and pnpm are installed

Open **PowerShell** (press the Windows key, type `PowerShell`, and press Enter) and run:

```powershell
node -v
pnpm -v
```

- If `node -v` prints `v20...` or higher, Node.js is ready.
- If `pnpm -v` prints a version number (such as `12.6.0`), pnpm is ready.

### If `node` is not found

You have two options on a managed UCL Windows laptop:

1. **Standard install (recommended if IT allows it):** Ask UCL IT to install **Node.js LTS (v20 or newer)** from [nodejs.org](https://nodejs.org/), or install it from the Software Center if available.
2. **Portable Node.js (no admin rights needed):**
   - Download the **Windows Binary (.zip)** (64-bit) from [nodejs.org](https://nodejs.org/).
   - Unzip it into a folder in your own user area (for example, `C:\Tools\node`).
   - Add that folder to your PowerShell `PATH` before starting the app, or ask IT to add it to your user environment variables:
     ```powershell
     $env:PATH = "C:\Tools\node;$env:PATH"
     node -v
     ```

### If `pnpm` is not found (but `node` works)

Run this once in PowerShell to activate pnpm via Node's built-in Corepack tool:

```powershell
corepack enable
pnpm -v
```

If Corepack is blocked by device policy, install pnpm into your user folder instead:

```powershell
npm install -g pnpm
```

---

## 2. One-time configuration (`.env`)

1. Open the project folder in File Explorer.
2. Copy `.env.example` and rename the copy to `.env`.
3. Open `.env` in Notepad (or VS Code) and fill in the values provided by your team:

```env
# SurveyMonkey Apply (Apply Connect OAuth2)
SURVEY_MONKEY_DOMAIN=your-site.smapply.org
SURVEY_MONKEY_ACCESS_TOKEN=...
SURVEY_MONKEY_REFRESH_TOKEN=...
SURVEY_MONKEY_CLIENT_ID=...
SURVEY_MONKEY_CLIENT_SECRET=...
SURVEY_MONKEY_PROGRAM_NAME=UCL Doc School - Test

# AI inference
AI_PROVIDER=anthropic
AI_MODEL=claude-opus-5-5
ANTHROPIC_API_KEY=...

# Local reviewer app
PORT=4327
REVIEWER_MOCK_MODE=false
REVIEWER_ADMIN_NAME=Your Name
```

### Important notes about `.env`

- **Start on the Test program first:** Leave `SURVEY_MONKEY_PROGRAM_NAME=UCL Doc School - Test` while you get familiar with the workflow. When you are ready to work on real applications, change it to `UELA 27-28 UCL EPSRC Doctoral Landscape Award - Application portal` and restart the app.
- **Automatic token rotation:** SurveyMonkey Apply replaces the refresh token every time it refreshes your login. The app automatically writes the new `SURVEY_MONKEY_ACCESS_TOKEN` and `SURVEY_MONKEY_REFRESH_TOKEN` back into your `.env` file. Keep `.env` private on this laptop — never email it or commit it to git.
- **Use a dedicated API key with a spending limit:** Set a monthly spending cap on the Anthropic (or other AI provider) API key used on this laptop so it can be revoked independently if needed.
- **Your name in audit notes:** Set `REVIEWER_ADMIN_NAME` to your name so private notes in Apply record who approved each blackout.

---

## 3. Starting the app

### Option A: Double-click `scripts\start.cmd` (easiest)

1. Open the `scripts` folder in File Explorer.
2. Double-click **`start.cmd`**.
3. On the very first run, it installs packages and builds the app automatically (this takes a minute or two).
4. Your default browser will open to `http://localhost:4327`.
5. Keep the black command window open while you work. Close the window (or press `Ctrl+C`) when you are finished.

### Option B: Run from PowerShell

Open PowerShell inside the project folder and run:

```powershell
pnpm install
pnpm run build
pnpm reviewer
```

Then open [http://localhost:4327](http://localhost:4327) in your browser.

### Trying it offline with fake data (Mock Mode)

To practice without connecting to SurveyMonkey Apply or spending AI credits, run in PowerShell:

```powershell
$env:REVIEWER_MOCK_MODE="true"
pnpm reviewer
```

(Or temporarily set `REVIEWER_MOCK_MODE=true` in `.env` and double-click `scripts\start.cmd`.)

---

## 4. Day-to-day workflow

1. Click **Scan** in the browser to fetch completed references from SurveyMonkey Apply.
   - References that have already been checked are skipped automatically unless the reference has been edited since the last check.
2. Click through each flagged reference. Proposed blackouts (`█████`) are highlighted in place, with the reason (`name` or `gendered`).
3. Toggle off any false positives, or use **Accept all name matches** to speed up obvious fixes.
4. Click **Approve** to write the blacked-out text back to Apply, or **Skip (mark clear)** if no changes are needed.
   - Neither action sends emails or triggers Apply automations.

---

## 5. Switching AI providers or models

The app uses the Vercel AI SDK, so you can switch models or providers by editing `.env` and restarting the app — no code changes needed.

| Provider | `AI_PROVIDER` | Example `AI_MODEL` | API key variable |
| --- | --- | --- | --- |
| **Anthropic (default)** | `anthropic` | `claude-opus-5-5` | `ANTHROPIC_API_KEY` |
| **Mistral** | `mistral` | `mistral-large-latest` | `MISTRAL_API_KEY` |
| **OpenAI** | `openai` | `gpt-4o` | `OPENAI_API_KEY` |

For example, to switch to Mistral:

```env
AI_PROVIDER=mistral
AI_MODEL=mistral-large-latest
MISTRAL_API_KEY=your-mistral-key
```

Save `.env`, close the running app window, and start it again.

---

## 6. How rollback works (undoing a blackout)

Every time you approve a blackout, the app saves a **private, admin-only note** on the application in SurveyMonkey Apply. Academic reviewers cannot see private notes.

Each note begins with `[DAY27-ANON-CHECK v1]` and records:
- Who approved the change and when
- Which words or phrases were blacked out
- The **verbatim original reference text** under `Original text:`

### To restore the original reference

1. Open the application in SurveyMonkey Apply as an admin.
2. Open the application's **Notes** panel and locate the private note marked `[DAY27-ANON-CHECK v1]`.
3. Copy the full text below `Original text:`.
4. Open the recommendation task in Apply, paste the original text back in, and save.

Because the task's `updated_at` timestamp will now be newer than the note, the next scan will treat it as updated if you need to re-check it.

---

## 7. Troubleshooting

- **"Port 4327 is already in use":** Another copy of the app is already running, or another program uses port `4327`. Close any open reviewer terminal window, or set `PORT=4328` in `.env` and restart.
- **"Windows protected your PC" / policy warning when running `start.cmd`:** Click **More info → Run anyway**, or run `pnpm reviewer` directly in PowerShell.
- **401 / Authentication error from SurveyMonkey Apply:** Your OAuth refresh token may have expired or been rotated on another machine. Obtain a fresh access and refresh token pair from the Apply admin who generated the credentials, update `.env`, and restart.
- **Need to verify the Test program before going live:** You can preview seeding fake test references into `UCL Doc School - Test` with:
  ```powershell
  pnpm seed:test -- --dry-run
  ```
  The seeding script strictly refuses to write to any program other than `UCL Doc School - Test`.
