import type {
  ApproveRequestBody,
  ApproveResponse,
  HealthResponse,
  ProgramOption,
  ProgramsResponse,
  ReferencesResponse,
  RefreshApplicationResponse,
  ScanStartResponse,
  ScanStatusResponse,
  ScanStopResponse,
  SelectProgramResponse,
  SkipResponse,
  ReopenResponse,
} from './types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string; message?: string };
      if (data.error) {
        message = data.error;
      } else if (data.message) {
        message = data.message;
      }
    } catch {
      const text = await response.text().catch(() => '');
      if (text) {
        message = text.slice(0, 240);
      }
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export function fetchPrograms(refresh = false): Promise<ProgramsResponse> {
  return requestJson<ProgramsResponse>(
    refresh ? '/api/programs?refresh=true' : '/api/programs',
  );
}

export function selectProgram(
  program: Pick<ProgramOption, 'id' | 'name'>,
): Promise<SelectProgramResponse> {
  return requestJson<SelectProgramResponse>('/api/program', {
    method: 'POST',
    body: JSON.stringify({ programId: program.id, programName: program.name }),
  });
}

export function startScan(resume = false): Promise<ScanStartResponse> {
  return requestJson<ScanStartResponse>('/api/scan', {
    method: 'POST',
    body: JSON.stringify({ resume }),
  });
}

export function stopScan(): Promise<ScanStopResponse> {
  return requestJson<ScanStopResponse>('/api/scan/pause', {
    method: 'POST',
  });
}

export function fetchScanStatus(): Promise<ScanStatusResponse> {
  return requestJson<ScanStatusResponse>('/api/scan/status');
}

export function fetchReferences(): Promise<ReferencesResponse> {
  return requestJson<ReferencesResponse>('/api/references');
}

export function approveReference(
  id: string,
  body: ApproveRequestBody,
): Promise<ApproveResponse> {
  return requestJson<ApproveResponse>(
    `/api/references/${encodeURIComponent(id)}/approve`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function reopenReference(id: string): Promise<ReopenResponse> {
  return requestJson<ReopenResponse>(
    `/api/references/${encodeURIComponent(id)}/reopen`,
    { method: 'POST', body: '{}' },
  );
}

export function skipReference(
  id: string,
  adminName?: string,
): Promise<SkipResponse> {
  return requestJson<SkipResponse>(
    `/api/references/${encodeURIComponent(id)}/skip`,
    {
      method: 'POST',
      body: JSON.stringify(adminName ? { adminName } : {}),
    },
  );
}

export function refreshApplication(
  applicationId: number,
): Promise<RefreshApplicationResponse> {
  return requestJson<RefreshApplicationResponse>(
    `/api/applications/${applicationId}/refresh`,
    {
      method: 'POST',
    },
  );
}
