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
                <span className="badge badge-model" title="Active inference provider and model">
                  {health.provider} / {health.model}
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
          <label className="admin-field">
            <span className="admin-label">Reviewer</span>
            <input
              type="text"
              className="admin-input"
              value={adminName}
              onChange={(e) => onAdminNameChange(e.target.value)}
              placeholder="Admin name"
              aria-label="Admin name for audit note"
            />
          </label>

          <button
            type="button"
            className="btn btn-primary btn-scan"
            onClick={onStartScan}
            disabled={isScanning || Boolean(healthError)}
          >
            {isScanning ? 'Scanning...' : 'Scan References'}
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
                ? 'Scanning references'
                : scanStatus.state === 'done'
                  ? 'Scan complete'
                  : 'Scan error'}
            </span>
            <span className="scan-bar-stats">
              <strong>
                {scanStatus.scanned} / {scanStatus.total}
              </strong>{' '}
              scanned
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
