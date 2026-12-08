import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReviewerDb } from './db.js';

describe('ReviewerDb (node:sqlite)', () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('creates parent directories, persists data across reopen, and recovers running scans to paused on startup', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'clara-db-test-'));
    const dbFile = path.join(tempDir, 'nested', 'clara.db');

    const db1 = new ReviewerDb(dbFile, () => new Date('2026-12-08T10:00:00Z'));
    db1.upsertProgram(2, 'UCL Doc School - Test', '2026-12-08T10:00:00Z');
    const scan = db1.createScan(2, '2026-12-08T10:00:00Z', 3);
    expect(scan.status).toBe('running');

    db1.upsertApplications([
      {
        applicationId: 101,
        programId: 2,
        referenceId: 'APP-101',
        applicantId: 501,
        applicantFirstName: 'Priya',
        applicantLastName: 'Patel',
      },
      {
        applicationId: 102,
        programId: 2,
        referenceId: 'APP-102',
        applicantId: 502,
        applicantFirstName: 'Tariq',
        applicantLastName: 'Al-Mansoor',
      },
      {
        applicationId: 103,
        programId: 2,
        referenceId: 'APP-103',
        applicantId: 503,
        applicantFirstName: 'Alex',
        applicantLastName: 'Example',
      },
    ]);

    db1.markApplicationSynced(101, {
      lastSyncedAt: '2026-12-08T10:01:00Z',
      lastScanId: scan.id,
      syncError: null,
    });
    db1.upsertReference({
      id: '101:1001:ref_q1',
      applicationId: 101,
      programId: 2,
      taskId: 1001,
      questionId: 'ref_q1',
      refereeName: 'Dr Vance',
      applyUpdatedAt: '2026-12-08T09:00:00Z',
      originalText: 'Priya Patel is great.',
      answerShape: 'string',
      status: 'pending',
      spansJson: JSON.stringify([
        {
          id: 's1',
          start: 0,
          end: 11,
          text: 'Priya Patel',
          kind: 'name',
          source: 'exact-name',
          reason: 'Applicant name',
        },
      ]),
      checkedAt: '2026-12-08T10:01:00Z',
      checkedProvider: 'mock',
      checkedModel: 'mock-deterministic',
      lastSyncedAt: '2026-12-08T10:01:00Z',
    });
    db1.upsertReference({
      id: '101:1002:ref_q1',
      applicationId: 101,
      programId: 2,
      taskId: 1002,
      questionId: 'ref_q1',
      originalText: 'The candidate is great.',
      answerShape: 'string',
      status: 'clean',
      spansJson: '[]',
      checkedAt: '2026-12-08T10:01:00Z',
      lastSyncedAt: '2026-12-08T10:01:00Z',
    });
    db1.addScanError(scan.id, 'Transient warning', '2026-12-08T10:01:30Z', {
      applicationId: 102,
    });
    db1.close();

    // Simulate process restart at 10:05:00Z
    const db2 = new ReviewerDb(dbFile, () => new Date('2026-12-08T10:05:00Z'));
    const recoveredScan = db2.getLatestScanForProgram(2);
    expect(recoveredScan).not.toBeNull();
    expect(recoveredScan?.status).toBe('paused');
    expect(recoveredScan?.paused_at).toBe('2026-12-08T10:05:00.000Z');

    // Only apps 102 and 103 remain for this scan
    const remaining = db2.listRemainingApplicationsForScan(2, scan.id);
    expect(remaining.map((a) => a.application_id)).toEqual([102, 103]);

    // Non-clean references exclude clean ones by default
    const flaggedRefs = db2.listReferencesForProgram(2);
    expect(flaggedRefs).toHaveLength(1);
    expect(flaggedRefs[0]?.id).toBe('101:1001:ref_q1');
    expect(flaggedRefs[0]?.applicant_first_name).toBe('Priya');

    const allRefs = db2.listReferencesForProgram(2, { includeClean: true });
    expect(allRefs).toHaveLength(2);

    const errors = db2.listScanErrors(scan.id);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe('Transient warning');

    db2.close();
  });
});
