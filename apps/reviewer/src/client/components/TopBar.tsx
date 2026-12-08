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
  onStopScan: () => void;
}

function getPhaseHeadline(status: ScanStatusResponse, isStartingScan: boolean): string {
  if (isStartingScan) return 'Starting scan';
  if (status.phase === 'stopping') return 'Stopping scan...';
  if (status.state === 'stopped') return 'Scan stopped';
  if (status.state === 'done') return 'Scan complete';
  if (status.state === 'error') return 'Scan error';

  switch (status.phase) {
    case 'loading-programs':
      return 'Step 1/3 · Finding program';
    case 'listing-applications':
      return 'Step 1/3 · Listing applications';
    case 'fetching-references':
      return 'Step 2/3 · Reading recommendation tasks & notes';
    case 'checking-references':
      return 'Step 3/3 · Checking references';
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
              {isStopping ? 'Stopping...' : 'Stop Scan'}
            </button>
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
