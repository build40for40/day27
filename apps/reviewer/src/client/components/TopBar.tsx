import type {
  HealthResponse,
  ProgramOption,
  ScanStatusResponse,
} from '../types';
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
  onResumeScan: () => void;
  onStopScan: () => void;
}

function getPhaseHeadline(status: ScanStatusResponse, isStartingScan: boolean): string {
  if (isStartingScan) return 'Starting scan';
  if (status.phase === 'stopping') return 'Pausing scan...';
  if (status.state === 'paused' || status.state === 'stopped') return 'Scan paused';
  if (status.state === 'done') return 'Scan complete';
  if (status.state === 'error') return 'Scan error';

  switch (status.phase) {
    case 'loading-programs':
      return 'Step 1/2 · Finding program';
    case 'listing-applications':
      return 'Step 1/2 · Listing applications';
    case 'fetching-references':
    case 'checking-references':
      return 'Step 2/2 · Scanning & checking applications';
    default:
      return 'Scanning references';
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
  onResumeScan,
  onStopScan,
}: TopBarProps) {
  const isScanning = isStartingScan || scanStatus.state === 'running';
  const isStopping = isStoppingScan || scanStatus.phase === 'stopping';
  const canResume = !isScanning && Boolean(scanStatus.canResume);

  const hasAppProgress = (scanStatus.applicationsTotal ?? 0) > 0;
  const progressCurrent = hasAppProgress
    ? (scanStatus.applicationsFetched ?? 0)
    : scanStatus.scanned;
  const progressTotal = hasAppProgress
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
            <h1 className="brand-title">Reference Anonymisation Reviewer</h1>
            {health ? (
              <div className="badge-row" aria-label="Environment status">
                <span
                  className={`badge ${
                    health.mode === 'live' ? 'badge-mode-live' : 'badge-mode-mock'
                  }`}
                >
                  {health.mode === 'live' ? 'LIVE' : 'MOCK'}
                </span>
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
                Server offline: {healthError}
              </span>
            ) : (
              <span className="badge badge-muted">Connecting...</span>
            )}
          </div>
        </div>

        <div className="topbar-controls">
          {isScanning ? (
            <button
              type="button"
              className="btn btn-danger btn-stop-scan"
              onClick={onStopScan}
              disabled={isStopping}
            >
              {isStopping ? 'Pausing...' : 'Pause Scan'}
            </button>
          ) : canResume ? (
            <div className="scan-resume-group">
              <button
                type="button"
                className="btn btn-primary btn-scan"
                onClick={onResumeScan}
                disabled={Boolean(healthError) || isSwitchingProgram}
              >
                Resume Scan
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onStartScan}
                disabled={Boolean(healthError) || isSwitchingProgram}
                title="Discard paused progress and scan from the beginning"
              >
                Restart
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-scan"
              onClick={onStartScan}
              disabled={Boolean(healthError) || isSwitchingProgram}
            >
              Scan References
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
                    {scanStatus.applicationsFetched ?? 0} / {scanStatus.applicationsTotal}
                  </strong>{' '}
                  apps
                  <span className="dot-sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <strong>
                {scanStatus.scanned} / {scanStatus.total}
              </strong>{' '}
              checked
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <strong>{scanStatus.flagged}</strong> flagged
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <strong>{scanStatus.skipped}</strong> skipped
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
                  : `${errorsList.length} error${errorsList.length === 1 ? '' : 's'} occurred during scan`}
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
