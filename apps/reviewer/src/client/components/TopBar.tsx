import type {
  HealthResponse,
  ProgramOption,
  ScanStatusResponse,
} from '../types';
import { ClaraMark } from './ClaraMark';
import { ProgramSelector } from './ProgramSelector';

interface TopBarProps {
  health: HealthResponse | null;
  healthError: string | null;
  programs: ProgramOption[];
  isLoadingPrograms: boolean;
  isSwitchingProgram: boolean;
  scanStatus: ScanStatusResponse;
  isStartingScan: boolean;
  isStoppingScan: boolean;
  onSelectProgram: (program: ProgramOption) => void;
  onRefreshPrograms: () => void;
  onStartScan: () => void;
  onStopScan: () => void;
}

function getPhaseHeadline(status: ScanStatusResponse, isStartingScan: boolean): string {
  if (isStartingScan) return 'Opening Apply';
  if (status.phase === 'stopping') return 'Stopping…';
  if (status.state === 'stopped') return 'Stopped reading';
  if (status.state === 'done') return 'Done reading';
  if (status.state === 'error') return "I couldn't finish reading";

  switch (status.phase) {
    case 'loading-programs':
      return 'Step 1 of 3 · Finding the program';
    case 'listing-applications':
      return 'Step 1 of 3 · Listing applications';
    case 'fetching-references':
      return 'Step 2 of 3 · Fetching references and notes';
    case 'checking-references':
      return "Step 3 of 3 · I'm reading references";
    default:
      return "I'm reading references";
  }
}

export function TopBar({
  health,
  healthError,
  programs,
  isLoadingPrograms,
  isSwitchingProgram,
  scanStatus,
  isStartingScan,
  isStoppingScan,
  onSelectProgram,
  onRefreshPrograms,
  onStartScan,
  onStopScan,
}: TopBarProps) {
  const isScanning = isStartingScan || scanStatus.state === 'running';
  const isStopping = isStoppingScan || scanStatus.phase === 'stopping';

  const isFetchingApps =
    scanStatus.state === 'running' &&
    scanStatus.phase === 'fetching-references' &&
    (scanStatus.applicationsTotal ?? 0) > 0;

  const progressCurrent = isFetchingApps
    ? (scanStatus.applicationsFetched ?? 0)
    : scanStatus.scanned;
  const progressTotal = isFetchingApps
    ? (scanStatus.applicationsTotal ?? 0)
    : scanStatus.total;

  const progressPct =
    progressTotal > 0
      ? Math.min(100, Math.round((progressCurrent / progressTotal) * 100))
      : scanStatus.state === 'done'
        ? 100
        : 0;

  const isIndeterminate =
    scanStatus.state === 'running' && progressTotal === 0;

  const errorsList = scanStatus.errors ?? [];
  const hasErrors = Boolean(scanStatus.error) || errorsList.length > 0;

  return (
    <header className="topbar">
      <div className="topbar-row">
        <div className="topbar-brand">
          <div className="brand-title-group">
            <div className="wordmark">
              <ClaraMark size={34} />
              <h1 className="brand-title">Clara</h1>
            </div>
            <span className="brand-tagline">Read the work, not the person</span>
            {health ? (
              <div className="badge-row" aria-label="Environment status">
                {health.mode !== 'live' && (
                  <span
                    className="badge badge-mode-mock"
                    title="Practice mode: fake references from the fixtures, nothing is sent to Apply"
                  >
                    Practice mode
                  </span>
                )}
                <ProgramSelector
                  programs={programs}
                  selectedProgramName={health.programName}
                  selectedProgramId={health.programId}
                  isLoading={isLoadingPrograms}
                  isSwitching={isSwitchingProgram}
                  disabled={isScanning}
                  onSelect={onSelectProgram}
                  onRefresh={onRefreshPrograms}
                />
              </div>
            ) : healthError ? (
              <span className="badge badge-error" role="alert">
                I can't reach the app on this laptop: {healthError}
              </span>
            ) : (
              <span className="badge badge-muted">Waking up…</span>
            )}
          </div>
        </div>

        <div className="topbar-controls">
          {isScanning ? (
            <button
              type="button"
              className="btn btn-outline btn-stop-scan"
              onClick={onStopScan}
              disabled={isStopping}
            >
              {isStopping ? 'Stopping…' : 'Stop reading'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-scan"
              onClick={onStartScan}
              disabled={Boolean(healthError) || isSwitchingProgram}
            >
              Read references
            </button>
          )}
        </div>
      </div>

      {(scanStatus.state !== 'idle' || isStartingScan) && (
        <div
          className={`scan-bar scan-bar-${scanStatus.state}`}
          role="status"
          aria-live="polite"
        >
          <div className="scan-bar-meta">
            <div className="scan-bar-headline">
              <span className="scan-bar-state">
                {getPhaseHeadline(scanStatus, isStartingScan)}
              </span>
              {scanStatus.detail && (
                <span className="scan-bar-detail">{scanStatus.detail}</span>
              )}
            </div>
            <span className="scan-bar-stats">
              {(scanStatus.applicationsTotal ?? 0) > 0 && (
                <>
                  <strong>
                    {scanStatus.applicationsFetched ?? 0} of {scanStatus.applicationsTotal}
                  </strong>{' '}
                  applications
                  <span className="dot-sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <strong>
                {scanStatus.scanned} of {scanStatus.total}
              </strong>{' '}
              read
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <strong>{scanStatus.flagged}</strong> need your eye
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <strong>{scanStatus.skipped}</strong> already done
            </span>
          </div>

          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={Math.max(1, progressTotal)}
            aria-valuenow={progressCurrent}
          >
            <div
              className={`progress-fill ${
                isIndeterminate ? 'progress-indeterminate' : ''
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {hasErrors && (
            <div className="scan-errors-panel" role="alert">
              <div className="scan-errors-title">
                {scanStatus.error
                  ? scanStatus.error
                  : `${errorsList.length} ${errorsList.length === 1 ? 'thing' : 'things'} went wrong while I was reading`}
              </div>
              {errorsList.length > 0 && (
                <ul className="scan-errors-list">
                  {errorsList.slice(-8).map((entry, idx) => (
                    <li key={`${entry.at}-${idx}`}>
                      {entry.id ? <code>{entry.id}</code> : null}{' '}
                      {entry.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </header>
  );
}
