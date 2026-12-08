import type {
  ApproveRequestBody,
  ApproveResponse,
  HealthResponse,
  ReferencesResponse,
  ScanStartResponse,
  ScanStatusResponse,
  SkipResponse,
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

export function startScan(): Promise<ScanStartResponse> {
  return requestJson<ScanStartResponse>('/api/scan', {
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
