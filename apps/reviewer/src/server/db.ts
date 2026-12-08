import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ScanDbStatus = 'running' | 'paused' | 'done' | 'error';
export type ReferenceDbStatus = 'clean' | 'pending' | 'approved' | 'cleared';

export interface ProgramRow {
  program_id: number;
  name: string;
  last_synced_at: string;
}

export interface ScanRow {
  id: number;
  program_id: number;
  status: ScanDbStatus;
  started_at: string;
  paused_at: string | null;
  completed_at: string | null;
  applications_total: number;
  applications_processed: number;
  references_checked: number;
  references_flagged: number;
  references_skipped: number;
  last_error: string | null;
}

export interface ApplicationRow {
  application_id: number;
  program_id: number;
  reference_id: string | null;
  applicant_id: number | null;
  applicant_first_name: string;
  applicant_last_name: string;
  apply_updated_at: string | null;
  last_synced_at: string | null;
  last_scan_id: number | null;
  sync_error: string | null;
}

export interface ReferenceRow {
  id: string;
  application_id: number;
  program_id: number;
  task_id: number;
  recommendation_id: number | null;
  question_id: string;
  referee_name: string | null;
  apply_updated_at: string | null;
  original_text: string;
  answer_shape: string;
  raw_task_data_json: string | null;
  status: ReferenceDbStatus;
  spans_json: string;
  checked_at: string | null;
  checked_provider: string | null;
  checked_model: string | null;
  last_synced_at: string;
  apply_note_id: string | null;
}

export interface ReferenceWithAppRow extends ReferenceRow {
  application_ref: string | null;
  applicant_id: number | null;
  applicant_first_name: string;
  applicant_last_name: string;
  program_name: string | null;
}

export interface ScanErrorRow {
  id: number;
  scan_id: number;
  application_id: number | null;
  reference_id: string | null;
  message: string;
  created_at: string;
}

export interface UpsertApplicationInput {
  applicationId: number;
  programId: number;
  referenceId?: string | null;
  applicantId?: number | null;
  applicantFirstName: string;
  applicantLastName: string;
  applyUpdatedAt?: string | null;
}

export interface UpsertReferenceInput {
  id: string;
  applicationId: number;
  programId: number;
  taskId: number;
  recommendationId?: number | null;
  questionId: string;
  refereeName?: string | null;
  applyUpdatedAt?: string | null;
  originalText: string;
  answerShape: string;
  rawTaskDataJson?: string | null;
  status: ReferenceDbStatus;
  spansJson: string;
  checkedAt?: string | null;
  checkedProvider?: string | null;
  checkedModel?: string | null;
  lastSyncedAt: string;
  applyNoteId?: string | null;
}

export interface UpdateScanPatch {
  status?: ScanDbStatus;
  pausedAt?: string | null;
  completedAt?: string | null;
  applicationsTotal?: number;
  applicationsProcessed?: number;
  referencesChecked?: number;
  referencesFlagged?: number;
  referencesSkipped?: number;
  lastError?: string | null;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS programs (
  program_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  last_synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(program_id),
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  paused_at TEXT,
  completed_at TEXT,
  applications_total INTEGER NOT NULL DEFAULT 0,
  applications_processed INTEGER NOT NULL DEFAULT 0,
  references_checked INTEGER NOT NULL DEFAULT 0,
  references_flagged INTEGER NOT NULL DEFAULT 0,
  references_skipped INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS applications (
  application_id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES programs(program_id),
  reference_id TEXT,
  applicant_id INTEGER,
  applicant_first_name TEXT NOT NULL,
  applicant_last_name TEXT NOT NULL,
  apply_updated_at TEXT,
  last_synced_at TEXT,
  last_scan_id INTEGER REFERENCES scans(id),
  sync_error TEXT
);

CREATE TABLE IF NOT EXISTS reference_items (
  id TEXT PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(application_id) ON DELETE CASCADE,
  program_id INTEGER NOT NULL,
  task_id INTEGER NOT NULL,
  recommendation_id INTEGER,
  question_id TEXT NOT NULL,
  referee_name TEXT,
  apply_updated_at TEXT,
  original_text TEXT NOT NULL,
  answer_shape TEXT NOT NULL,
  raw_task_data_json TEXT,
  status TEXT NOT NULL,
  spans_json TEXT NOT NULL,
  checked_at TEXT,
  checked_provider TEXT,
  checked_model TEXT,
  last_synced_at TEXT NOT NULL,
  apply_note_id TEXT
);

CREATE TABLE IF NOT EXISTS scan_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  application_id INTEGER,
  reference_id TEXT,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scans_program_id ON scans(program_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_applications_program_id ON applications(program_id);
CREATE INDEX IF NOT EXISTS idx_reference_items_program_status ON reference_items(program_id, status);
CREATE INDEX IF NOT EXISTS idx_reference_items_app_id ON reference_items(application_id);
CREATE INDEX IF NOT EXISTS idx_scan_errors_scan_id ON scan_errors(scan_id, id DESC);
`;

export class ReviewerDb {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string, now: () => Date = () => new Date()) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA_SQL);

    // Startup recovery: any scan still marked 'running' was interrupted by a restart/crash.
    const nowIso = now().toISOString();
    this.db
      .prepare(
        `UPDATE scans
         SET status = 'paused', paused_at = ?
         WHERE status = 'running'`,
      )
      .run(nowIso);
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  // --- Programs ---

  upsertProgram(programId: number, name: string, lastSyncedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO programs (program_id, name, last_synced_at)
         VALUES (?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           name = excluded.name,
           last_synced_at = excluded.last_synced_at`,
      )
      .run(programId, name, lastSyncedAt);
  }

  getProgram(programId: number): ProgramRow | null {
    const row = this.db
      .prepare(
        `SELECT program_id, name, last_synced_at
         FROM programs
         WHERE program_id = ?`,
      )
      .get(programId) as ProgramRow | undefined;
    return row ?? null;
  }

  findProgramByName(name: string): ProgramRow | null {
    const normalized = name.trim().toLowerCase();
    const row = this.db
      .prepare(
        `SELECT program_id, name, last_synced_at
         FROM programs
         WHERE lower(trim(name)) = ?
         LIMIT 1`,
      )
      .get(normalized) as ProgramRow | undefined;
    return row ?? null;
  }

  listPrograms(): ProgramRow[] {
    return this.db
      .prepare(
        `SELECT program_id, name, last_synced_at
         FROM programs
         ORDER BY name ASC`,
      )
      .all() as unknown as ProgramRow[];
  }

  // --- Scans ---

  createScan(
    programId: number,
    startedAt: string,
    applicationsTotal = 0,
  ): ScanRow {
    const result = this.db
      .prepare(
        `INSERT INTO scans (
           program_id, status, started_at, applications_total,
           applications_processed, references_checked, references_flagged, references_skipped
         ) VALUES (?, 'running', ?, ?, 0, 0, 0, 0)`,
      )
      .run(programId, startedAt, applicationsTotal);
    const id = Number(result.lastInsertRowid);
    return this.getScan(id)!;
  }

  getScan(scanId: number): ScanRow | null {
    const row = this.db
      .prepare(
        `SELECT id, program_id, status, started_at, paused_at, completed_at,
                applications_total, applications_processed, references_checked,
                references_flagged, references_skipped, last_error
         FROM scans
         WHERE id = ?`,
      )
      .get(scanId) as ScanRow | undefined;
    return row ?? null;
  }

  getLatestScanForProgram(programId: number): ScanRow | null {
    const row = this.db
      .prepare(
        `SELECT id, program_id, status, started_at, paused_at, completed_at,
                applications_total, applications_processed, references_checked,
                references_flagged, references_skipped, last_error
         FROM scans
         WHERE program_id = ?
         ORDER BY id DESC
         LIMIT 1`,
      )
      .get(programId) as ScanRow | undefined;
    return row ?? null;
  }

  updateScanProgress(scanId: number, patch: UpdateScanPatch): void {
    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.pausedAt !== undefined) {
      sets.push('paused_at = ?');
      params.push(patch.pausedAt);
    }
    if (patch.completedAt !== undefined) {
      sets.push('completed_at = ?');
      params.push(patch.completedAt);
    }
    if (patch.applicationsTotal !== undefined) {
      sets.push('applications_total = ?');
      params.push(patch.applicationsTotal);
    }
    if (patch.applicationsProcessed !== undefined) {
      sets.push('applications_processed = ?');
      params.push(patch.applicationsProcessed);
    }
    if (patch.referencesChecked !== undefined) {
      sets.push('references_checked = ?');
      params.push(patch.referencesChecked);
    }
    if (patch.referencesFlagged !== undefined) {
      sets.push('references_flagged = ?');
      params.push(patch.referencesFlagged);
    }
    if (patch.referencesSkipped !== undefined) {
      sets.push('references_skipped = ?');
      params.push(patch.referencesSkipped);
    }
    if (patch.lastError !== undefined) {
      sets.push('last_error = ?');
      params.push(patch.lastError);
    }

    if (sets.length === 0) {
      return;
    }

    params.push(scanId);
    this.db
      .prepare(`UPDATE scans SET ${sets.join(', ')} WHERE id = ?`)
      .run(...params);
  }

  addScanError(
    scanId: number,
    message: string,
    createdAt: string,
    opts?: { applicationId?: number | null; referenceId?: string | null },
  ): void {
    this.db
      .prepare(
        `INSERT INTO scan_errors (scan_id, application_id, reference_id, message, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        scanId,
        opts?.applicationId ?? null,
        opts?.referenceId ?? null,
        message,
        createdAt,
      );
  }

  listScanErrors(scanId: number, limit = 50): ScanErrorRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, scan_id, application_id, reference_id, message, created_at
         FROM scan_errors
         WHERE scan_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(scanId, limit) as unknown as ScanErrorRow[];
    return rows.reverse();
  }

  // --- Applications ---

  upsertApplications(apps: readonly UpsertApplicationInput[]): void {
    if (apps.length === 0) {
      return;
    }
    const stmt = this.db.prepare(
      `INSERT INTO applications (
         application_id, program_id, reference_id, applicant_id,
         applicant_first_name, applicant_last_name, apply_updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(application_id) DO UPDATE SET
         program_id = excluded.program_id,
         reference_id = COALESCE(excluded.reference_id, applications.reference_id),
         applicant_id = COALESCE(excluded.applicant_id, applications.applicant_id),
         applicant_first_name = CASE
           WHEN excluded.applicant_first_name != '' THEN excluded.applicant_first_name
           ELSE applications.applicant_first_name
         END,
         applicant_last_name = CASE
           WHEN excluded.applicant_last_name != '' THEN excluded.applicant_last_name
           ELSE applications.applicant_last_name
         END,
         apply_updated_at = COALESCE(excluded.apply_updated_at, applications.apply_updated_at)`,
    );

    this.db.exec('BEGIN');
    try {
      for (const app of apps) {
        stmt.run(
          app.applicationId,
          app.programId,
          app.referenceId ?? null,
          app.applicantId ?? null,
          app.applicantFirstName,
          app.applicantLastName,
          app.applyUpdatedAt ?? null,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  upsertApplication(app: UpsertApplicationInput): void {
    this.upsertApplications([app]);
  }

  getApplication(applicationId: number): ApplicationRow | null {
    const row = this.db
      .prepare(
        `SELECT application_id, program_id, reference_id, applicant_id,
                applicant_first_name, applicant_last_name, apply_updated_at,
                last_synced_at, last_scan_id, sync_error
         FROM applications
         WHERE application_id = ?`,
      )
      .get(applicationId) as ApplicationRow | undefined;
    return row ?? null;
  }

  listApplicationsForProgram(programId: number): ApplicationRow[] {
    return this.db
      .prepare(
        `SELECT application_id, program_id, reference_id, applicant_id,
                applicant_first_name, applicant_last_name, apply_updated_at,
                last_synced_at, last_scan_id, sync_error
         FROM applications
         WHERE program_id = ?
         ORDER BY application_id ASC`,
      )
      .all(programId) as unknown as ApplicationRow[];
  }

  listRemainingApplicationsForScan(
    programId: number,
    scanId: number,
  ): ApplicationRow[] {
    return this.db
      .prepare(
        `SELECT application_id, program_id, reference_id, applicant_id,
                applicant_first_name, applicant_last_name, apply_updated_at,
                last_synced_at, last_scan_id, sync_error
         FROM applications
         WHERE program_id = ?
           AND (last_scan_id IS NULL OR last_scan_id != ?)
         ORDER BY application_id ASC`,
      )
      .all(programId, scanId) as unknown as ApplicationRow[];
  }

  markApplicationSynced(
    applicationId: number,
    opts: {
      lastSyncedAt: string;
      lastScanId?: number;
      syncError?: string | null;
      applicantFirstName?: string;
      applicantLastName?: string;
      applicantId?: number | null;
      referenceId?: string | null;
      applyUpdatedAt?: string | null;
    },
  ): void {
    const sets: string[] = ['last_synced_at = ?', 'sync_error = ?'];
    const params: Array<string | number | null> = [
      opts.lastSyncedAt,
      opts.syncError ?? null,
    ];

    if (opts.lastScanId !== undefined) {
      sets.push('last_scan_id = ?');
      params.push(opts.lastScanId);
    }
    if (opts.applicantFirstName !== undefined && opts.applicantFirstName !== '') {
      sets.push('applicant_first_name = ?');
      params.push(opts.applicantFirstName);
    }
    if (opts.applicantLastName !== undefined && opts.applicantLastName !== '') {
      sets.push('applicant_last_name = ?');
      params.push(opts.applicantLastName);
    }
    if (opts.applicantId !== undefined) {
      sets.push('applicant_id = ?');
      params.push(opts.applicantId);
    }
    if (opts.referenceId !== undefined) {
      sets.push('reference_id = ?');
      params.push(opts.referenceId);
    }
    if (opts.applyUpdatedAt !== undefined) {
      sets.push('apply_updated_at = ?');
      params.push(opts.applyUpdatedAt);
    }

    params.push(applicationId);
    this.db
      .prepare(
        `UPDATE applications SET ${sets.join(', ')} WHERE application_id = ?`,
      )
      .run(...params);
  }

  // --- References ---

  upsertReference(ref: UpsertReferenceInput): void {
    this.db
      .prepare(
        `INSERT INTO reference_items (
           id, application_id, program_id, task_id, recommendation_id,
           question_id, referee_name, apply_updated_at, original_text,
           answer_shape, raw_task_data_json, status, spans_json,
           checked_at, checked_provider, checked_model, last_synced_at, apply_note_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           application_id = excluded.application_id,
           program_id = excluded.program_id,
           task_id = excluded.task_id,
           recommendation_id = excluded.recommendation_id,
           question_id = excluded.question_id,
           referee_name = COALESCE(excluded.referee_name, reference_items.referee_name),
           apply_updated_at = excluded.apply_updated_at,
           original_text = excluded.original_text,
           answer_shape = excluded.answer_shape,
           raw_task_data_json = excluded.raw_task_data_json,
           status = excluded.status,
           spans_json = excluded.spans_json,
           checked_at = COALESCE(excluded.checked_at, reference_items.checked_at),
           checked_provider = COALESCE(excluded.checked_provider, reference_items.checked_provider),
           checked_model = COALESCE(excluded.checked_model, reference_items.checked_model),
           last_synced_at = excluded.last_synced_at,
           apply_note_id = COALESCE(excluded.apply_note_id, reference_items.apply_note_id)`,
      )
      .run(
        ref.id,
        ref.applicationId,
        ref.programId,
        ref.taskId,
        ref.recommendationId ?? null,
        ref.questionId,
        ref.refereeName ?? null,
        ref.applyUpdatedAt ?? null,
        ref.originalText,
        ref.answerShape,
        ref.rawTaskDataJson ?? null,
        ref.status,
        ref.spansJson,
        ref.checkedAt ?? null,
        ref.checkedProvider ?? null,
        ref.checkedModel ?? null,
        ref.lastSyncedAt,
        ref.applyNoteId ?? null,
      );
  }

  getReference(id: string): ReferenceRow | null {
    const row = this.db
      .prepare(
        `SELECT id, application_id, program_id, task_id, recommendation_id,
                question_id, referee_name, apply_updated_at, original_text,
                answer_shape, raw_task_data_json, status, spans_json,
                checked_at, checked_provider, checked_model, last_synced_at, apply_note_id
         FROM reference_items
         WHERE id = ?`,
      )
      .get(id) as ReferenceRow | undefined;
    return row ?? null;
  }

  listReferencesForProgram(
    programId: number,
    opts: { includeClean?: boolean } = {},
  ): ReferenceWithAppRow[] {
    const whereClause = opts.includeClean
      ? 'r.program_id = ?'
      : "r.program_id = ? AND r.status != 'clean'";
    return this.db
      .prepare(
        `SELECT r.id, r.application_id, r.program_id, r.task_id, r.recommendation_id,
                r.question_id, r.referee_name, r.apply_updated_at, r.original_text,
                r.answer_shape, r.raw_task_data_json, r.status, r.spans_json,
                r.checked_at, r.checked_provider, r.checked_model, r.last_synced_at, r.apply_note_id,
                a.reference_id AS application_ref,
                a.applicant_id AS applicant_id,
                a.applicant_first_name AS applicant_first_name,
                a.applicant_last_name AS applicant_last_name,
                p.name AS program_name
         FROM reference_items r
         JOIN applications a ON a.application_id = r.application_id
         LEFT JOIN programs p ON p.program_id = r.program_id
         WHERE ${whereClause}
         ORDER BY r.application_id ASC, r.task_id ASC, r.id ASC`,
      )
      .all(programId) as unknown as ReferenceWithAppRow[];
  }

  listReferencesForApplication(applicationId: number): ReferenceWithAppRow[] {
    return this.db
      .prepare(
        `SELECT r.id, r.application_id, r.program_id, r.task_id, r.recommendation_id,
                r.question_id, r.referee_name, r.apply_updated_at, r.original_text,
                r.answer_shape, r.raw_task_data_json, r.status, r.spans_json,
                r.checked_at, r.checked_provider, r.checked_model, r.last_synced_at, r.apply_note_id,
                a.reference_id AS application_ref,
                a.applicant_id AS applicant_id,
                a.applicant_first_name AS applicant_first_name,
                a.applicant_last_name AS applicant_last_name,
                p.name AS program_name
         FROM reference_items r
         JOIN applications a ON a.application_id = r.application_id
         LEFT JOIN programs p ON p.program_id = r.program_id
         WHERE r.application_id = ?
         ORDER BY r.task_id ASC, r.id ASC`,
      )
      .all(applicationId) as unknown as ReferenceWithAppRow[];
  }

  updateReferenceStatus(
    id: string,
    opts: {
      status: ReferenceDbStatus;
      spansJson?: string;
      applyNoteId?: string | null;
      lastSyncedAt?: string;
      rawTaskDataJson?: string | null;
    },
  ): void {
    const sets: string[] = ['status = ?'];
    const params: Array<string | number | null> = [opts.status];

    if (opts.spansJson !== undefined) {
      sets.push('spans_json = ?');
      params.push(opts.spansJson);
    }
    if (opts.applyNoteId !== undefined) {
      sets.push('apply_note_id = ?');
      params.push(opts.applyNoteId);
    }
    if (opts.lastSyncedAt !== undefined) {
      sets.push('last_synced_at = ?');
      params.push(opts.lastSyncedAt);
    }
    if (opts.rawTaskDataJson !== undefined) {
      sets.push('raw_task_data_json = ?');
      params.push(opts.rawTaskDataJson);
    }

    params.push(id);
    this.db
      .prepare(`UPDATE reference_items SET ${sets.join(', ')} WHERE id = ?`)
      .run(...params);
  }

  updateReferenceSyncOnly(
    id: string,
    opts: {
      lastSyncedAt: string;
      applyUpdatedAt?: string | null;
      status?: ReferenceDbStatus;
      applyNoteId?: string | null;
      rawTaskDataJson?: string | null;
      refereeName?: string | null;
    },
  ): void {
    const sets: string[] = ['last_synced_at = ?'];
    const params: Array<string | number | null> = [opts.lastSyncedAt];

    if (opts.applyUpdatedAt !== undefined) {
      sets.push('apply_updated_at = ?');
      params.push(opts.applyUpdatedAt);
    }
    if (opts.status !== undefined) {
      sets.push('status = ?');
      params.push(opts.status);
    }
    if (opts.applyNoteId !== undefined) {
      sets.push('apply_note_id = ?');
      params.push(opts.applyNoteId);
    }
    if (opts.rawTaskDataJson !== undefined) {
      sets.push('raw_task_data_json = ?');
      params.push(opts.rawTaskDataJson);
    }
    if (opts.refereeName !== undefined && opts.refereeName !== null) {
      sets.push('referee_name = ?');
      params.push(opts.refereeName);
    }

    params.push(id);
    this.db
      .prepare(`UPDATE reference_items SET ${sets.join(', ')} WHERE id = ?`)
      .run(...params);
  }

  updateSiblingTaskData(
    applicationId: number,
    taskId: number,
    recommendationId: number | null,
    rawTaskDataJson: string,
  ): void {
    if (recommendationId === null) {
      this.db
        .prepare(
          `UPDATE reference_items
           SET raw_task_data_json = ?
           WHERE application_id = ? AND task_id = ? AND recommendation_id IS NULL`,
        )
        .run(rawTaskDataJson, applicationId, taskId);
    } else {
      this.db
        .prepare(
          `UPDATE reference_items
           SET raw_task_data_json = ?
           WHERE application_id = ? AND task_id = ? AND recommendation_id = ?`,
        )
        .run(rawTaskDataJson, applicationId, taskId, recommendationId);
    }
  }
}
