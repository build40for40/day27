import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApplyAuthError,
  ApplyConfigError,
  ApplyHttpError,
  ApplyProgramGuardError,
  ApplyTaskStatus,
  ApplyTaskType,
  createApplyClient,
  type ApplyTask,
} from '../packages/apply/src/index.js';

const ALLOWED_PROGRAM_NAME = 'UCL Doc School - Test';

interface FixtureReference {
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

interface CliOptions {
  apply: boolean;
  dryRun: boolean;
  limit?: number;
  questionId?: string;
  programName: string;
  help: boolean;
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const FIXTURES_PATH = resolve(REPO_ROOT, 'fixtures/references.json');
const ENV_FILE_PATH = resolve(REPO_ROOT, '.env');

function printUsage(): void {
  console.log(`Usage: pnpm seed:test -- [options]

Seeds fake PhD applicants and references from fixtures/references.json into
the "${ALLOWED_PROGRAM_NAME}" SurveyMonkey Apply program.

SAFETY: This script strictly refuses to write to any program other than
"${ALLOWED_PROGRAM_NAME}". It will never touch UELA or any live program.

Options:
  --dry-run             Preview what would be created (default, no API writes)
  --apply               Create fake @example.com applicants, applications, and
                        attempt to PATCH their recommendation tasks in Apply
  --limit <n>           Only process the first <n> fixtures
  --question-id <key>   Question ID key to write in the recommendation task data
                        (defaults to the first existing key in task.data, or "DTH7sv69Iu",
                        the Test program's "Your reference" field)
  --program <name>      Must equal "${ALLOWED_PROGRAM_NAME}" (any other value is rejected)
  -h, --help            Show this help message
`);
}

function parseArgs(argv: string[]): CliOptions {
  let apply = false;
  let dryRun = false;
  let limit: number | undefined;
  let questionId: string | undefined;
  let programName = ALLOWED_PROGRAM_NAME;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--limit') {
      const next = argv[++i];
      const parsed = Number(next);
      if (!next || !Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`Invalid --limit value: "${next ?? ''}". Expected a positive integer.`);
      }
      limit = parsed;
    } else if (arg === '--question-id') {
      const next = argv[++i];
      if (!next || !next.trim()) {
        throw new Error('Missing value for --question-id.');
      }
      questionId = next.trim();
    } else if (arg === '--program') {
      const next = argv[++i];
      if (!next || !next.trim()) {
        throw new Error('Missing value for --program.');
      }
      programName = next.trim();
    } else {
      throw new Error(`Unknown argument: "${arg}". Run with --help for usage.`);
    }
  }

  if (apply && dryRun) {
    throw new Error('Cannot pass both --dry-run and --apply.');
  }

  return {
    apply,
    dryRun: !apply,
    limit,
    questionId,
    programName,
    help,
  };
}

/**
 * Loads KEY=VALUE pairs from repo-root `.env` into `process.env` without
 * overwriting variables already set in the environment. Never logs values.
 */
async function loadDotEnv(filePath: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return false;
    }
    throw err;
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }
    const [, key, rawVal] = match;
    if (process.env[key] !== undefined && process.env[key] !== '') {
      continue;
    }
    let val = rawVal.trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }

  return true;
}

function assertAllowedProgramName(name: string, source: string): void {
  if (name.trim().toLowerCase() !== ALLOWED_PROGRAM_NAME.toLowerCase()) {
    throw new ApplyProgramGuardError(
      `Refusing to seed program "${name}" (from ${source}). This script ONLY writes to "${ALLOWED_PROGRAM_NAME}" and never touches UELA or any other program.`,
    );
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'applicant';
}

function buildFakeEmail(fixture: FixtureReference): string {
  const first = slugify(fixture.applicantFirstName);
  const last = slugify(fixture.applicantLastName);
  const id = slugify(fixture.id);
  return `${first}.${last}.${id}@example.com`;
}

async function loadFixtures(limit?: number): Promise<FixtureReference[]> {
  const raw = await readFile(FIXTURES_PATH, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('fixtures/references.json must contain a JSON array.');
  }
  const fixtures = parsed as FixtureReference[];
  return limit !== undefined ? fixtures.slice(0, limit) : fixtures;
}

function summarizeCategories(fixtures: FixtureReference[]): string {
  const counts = new Map<string, number>();
  for (const item of fixtures) {
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, count]) => `${cat}=${count}`)
    .join(', ');
}

function resolveQuestionKey(task: ApplyTask, explicitKey?: string): string {
  if (explicitKey) {
    return explicitKey;
  }
  if (task.data && typeof task.data === 'object') {
    const keys = Object.keys(task.data);
    if (keys.length > 0) {
      return keys[0];
    }
  }
  // The Test program's referee form keeps the letter in "Your reference".
  return 'DTH7sv69Iu';
}

async function runDryRun(fixtures: FixtureReference[], questionId?: string): Promise<void> {
  console.log(`[dry-run] Target program (enforced): ${ALLOWED_PROGRAM_NAME}`);
  console.log(`[dry-run] Loaded ${fixtures.length} fixtures (${summarizeCategories(fixtures)})`);
  console.log(`[dry-run] Question key override: ${questionId ?? '(auto-detect from task.data, fallback "DTH7sv69Iu")'}`);
  console.log('');

  for (const fixture of fixtures) {
    const email = buildFakeEmail(fixture);
    console.log(
      `  - ${fixture.id} [${fixture.category}] ${fixture.applicantFirstName} ${fixture.applicantLastName} <${email}> | text=${fixture.text.length} chars | expectedBlackouts=${fixture.expectedBlackouts.length}`,
    );
  }

  console.log('');
  console.log('[dry-run] No changes were sent to SurveyMonkey Apply.');
  console.log('[dry-run] Re-run with --apply to seed "UCL Doc School - Test".');
}

async function runApply(fixtures: FixtureReference[], questionId?: string): Promise<void> {
  await loadDotEnv(ENV_FILE_PATH);

  // If SURVEY_MONKEY_PROGRAM_NAME is configured in .env, make sure the user
  // didn't accidentally point .env at UELA before running the seeder.
  const envProgram = process.env.SURVEY_MONKEY_PROGRAM_NAME?.trim();
  if (envProgram) {
    assertAllowedProgramName(envProgram, 'SURVEY_MONKEY_PROGRAM_NAME');
  }

  const client = createApplyClient({
    allowedProgramName: ALLOWED_PROGRAM_NAME,
    envFilePath: ENV_FILE_PATH,
  });

  console.log(`[apply] Connected to ${client.baseUrl}`);
  console.log(`[apply] Looking up program "${ALLOWED_PROGRAM_NAME}"...`);

  const programs = await client.listPrograms();
  const targetProgram = programs.find(
    (program) => program.name.trim().toLowerCase() === ALLOWED_PROGRAM_NAME.toLowerCase(),
  );

  if (!targetProgram) {
    const available = programs.map((p) => `"${p.name}" (id=${p.id})`).join(', ') || '(none)';
    throw new Error(
      `Could not find program "${ALLOWED_PROGRAM_NAME}" in SurveyMonkey Apply. Available programs: ${available}`,
    );
  }

  assertAllowedProgramName(targetProgram.name, 'SurveyMonkey Apply program lookup');
  const guardContext = {
    programId: targetProgram.id,
    programName: targetProgram.name,
  };

  console.log(
    `[apply] Found "${targetProgram.name}" (id=${targetProgram.id}). Seeding ${fixtures.length} fixtures (${summarizeCategories(fixtures)})...`,
  );

  let usersCreated = 0;
  let appsCreated = 0;
  let tasksPatched = 0;
  let missingRecTaskCount = 0;
  let patchErrorCount = 0;

  for (const fixture of fixtures) {
    const email = buildFakeEmail(fixture);
    const title = `Day 27 Test (${fixture.id}) - ${fixture.applicantFirstName} ${fixture.applicantLastName}`;

    try {
      const user = await client.createUser(
        {
          first_name: fixture.applicantFirstName,
          last_name: fixture.applicantLastName,
          email,
          is_active: true,
        },
        guardContext,
      );
      usersCreated += 1;

      const app = await client.createApplication({
        program: targetProgram.id,
        applicant: user.id,
        title,
      });
      appsCreated += 1;

      const tasks = await client.listApplicationTasks(app.id);
      const recTask = tasks.find((task) => task.type === ApplyTaskType.RECOMMENDATION);

      if (!recTask) {
        missingRecTaskCount += 1;
        console.log(
          `  [warn] ${fixture.id}: created user=${user.id} (${email}) and app=${app.id}, but no Recommendation task (type=${ApplyTaskType.RECOMMENDATION}) exists on this application.`,
        );
        continue;
      }

      const key = resolveQuestionKey(recTask, questionId);
      try {
        await client.patchTask(
          app.id,
          recTask.id,
          { [key]: fixture.text },
          ApplyTaskStatus.COMPLETED,
          guardContext,
        );
        tasksPatched += 1;
        console.log(
          `  [ok]   ${fixture.id}: user=${user.id}, app=${app.id}, patched recommendation task=${recTask.id} (key="${key}")`,
        );
      } catch (patchErr) {
        patchErrorCount += 1;
        const statusInfo =
          patchErr instanceof ApplyHttpError
            ? `HTTP ${patchErr.status} ${patchErr.statusText}`
            : patchErr instanceof Error
              ? patchErr.message
              : 'Unknown error';
        console.log(
          `  [warn] ${fixture.id}: created user=${user.id} and app=${app.id}, but PATCH task=${recTask.id} failed (${statusInfo}).`,
        );
      }
    } catch (err) {
      const detail =
        err instanceof ApplyHttpError
          ? `HTTP ${err.status} ${err.statusText}`
          : err instanceof Error
            ? err.message
            : 'Unknown error';
      console.error(`  [err]  ${fixture.id} (${email}): ${detail}`);
      if (err instanceof ApplyProgramGuardError || err instanceof ApplyAuthError) {
        throw err;
      }
    }
  }

  console.log('');
  console.log('[apply] Summary:');
  console.log(`  Users created:              ${usersCreated}/${fixtures.length}`);
  console.log(`  Applications created:       ${appsCreated}/${fixtures.length}`);
  console.log(`  Recommendation tasks saved: ${tasksPatched}/${fixtures.length}`);

  if (missingRecTaskCount > 0) {
    console.log('');
    console.log('[guidance] No Recommendation task (type 7) was found on seeded applications.');
    console.log(
      '  The SurveyMonkey Apply API cannot create forms or tasks. To finish setup:',
    );
    console.log(
      `  1. Open "${ALLOWED_PROGRAM_NAME}" in the SurveyMonkey Apply admin UI.`,
    );
    console.log(
      '  2. Add a Recommendation task (type 7) to the first stage matching the UELA reference form.',
    );
    console.log(
      '  3. Re-run `pnpm seed:test -- --apply` (optionally with `--question-id <key>`).',
    );
  }

  if (patchErrorCount > 0) {
    console.log('');
    console.log('[guidance] Some recommendation task PATCH calls were rejected by Apply.');
    console.log(
      '  - Check the question ID key in your Test recommendation form and pass `--question-id <key>`.',
    );
    console.log(
      '  - If Apply requires a referee submission before PATCH is allowed, submit a test reference via the referee link first.',
    );
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  assertAllowedProgramName(options.programName, '--program');

  const fixtures = await loadFixtures(options.limit);
  if (options.dryRun) {
    await runDryRun(fixtures, options.questionId);
  } else {
    await runApply(fixtures, options.questionId);
  }
}

main().catch((err: unknown) => {
  if (
    err instanceof ApplyConfigError ||
    err instanceof ApplyProgramGuardError ||
    err instanceof ApplyAuthError ||
    err instanceof ApplyHttpError
  ) {
    console.error(`[error] ${err.message}`);
  } else if (err instanceof Error) {
    console.error(`[error] ${err.message}`);
  } else {
    console.error('[error] Unexpected failure.');
  }
  process.exitCode = 1;
});
