import type {
  HealthResponse,
  ProgramOption,
  ScanStatusResponse,
} from '../types';
import { Monocle } from './Monocle';
import { ProgramSelector } from './ProgramSelector';

interface TopBarProps {
  health: HealthResponse | null;
  healthError: string | null;
  programs: ProgramOption[];
  isLoadingPrograms: boolean;
  isSwitchingProgram: boolean;
  scanStatus: ScanStatusResponse;
  isStartingScan: boolean;
  adminName: string;
  onAdminNameChange: (name: string) => void;
  onSelectProgram: (program: ProgramOption) => void;
  onRefreshPrograms: () => void;
  onStartScan: () => void;
}

export function TopBar({
  health,
  healthError,
  programs,
  isLoadingPrograms,
  isSwitchingProgram,
  scanStatus,
  isStartingScan,
  adminName,
  onAdminNameChange,
  onSelectProgram,
  onRefreshPrograms,
  onStartScan,
}: TopBarProps) {
  const isScanning = isStartingScan || scanStatus.state === 'running';
  const progressPct =
    scanStatus.total > 0
      ? Math.min(100, Math.round((scanStatus.scanned / scanStatus.total) * 100))
      : scanStatus.state === 'done'
        ? 100
        : 0;

  return (
    <header className="topbar">
      <div className="topbar-row">
        <div className="topbar-brand">
          <div className="brand-title-group">
            <div className="wordmark">
              <Monocle size={30} />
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
              <span className="badge">Waking up…</span>
            )}
          </div>
        </div>

        <div className="topbar-controls">
          <label className="admin-field">
            <span className="admin-label">Your name</span>
            <input
              type="text"
              className="admin-input"
              value={adminName}
              onChange={(e) => onAdminNameChange(e.target.value)}
              placeholder="For the private note"
              aria-label="Your name, for the private note"
            />
          </label>

          <button
            type="button"
            className="btn btn-primary btn-scan"
            onClick={onStartScan}
            disabled={isScanning || Boolean(healthError)}
          >
            {isScanning ? 'Reading…' : 'Read references'}
          </button>
        </div>
      </div>

      {(scanStatus.state !== 'idle' || isStartingScan) && (
        <div
          className={`scan-bar scan-bar-${scanStatus.state}`}
          role="status"
          aria-live="polite"
        >
          <div className="scan-bar-meta">
            <span className="scan-bar-state">
              {scanStatus.state === 'running' || isStartingScan
                ? "I'm reading references"
                : scanStatus.state === 'done'
                  ? 'Done reading'
                  : "I couldn't finish reading"}
            </span>
            <span className="scan-bar-stats">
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

          {scanStatus.state === 'error' && scanStatus.error ? (
            <div className="scan-bar-error">{scanStatus.error}</div>
          ) : (
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={Math.max(1, scanStatus.total)}
              aria-valuenow={scanStatus.scanned}
            >
              <div
                className={`progress-fill ${
                  scanStatus.state === 'running' && scanStatus.total === 0
                    ? 'progress-indeterminate'
                    : ''
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>
      )}
    </header>
  );
}
