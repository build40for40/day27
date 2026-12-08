export class ApplyError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApplyError';
  }
}

export class ApplyConfigError extends ApplyError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApplyConfigError';
  }
}

export class ApplyReadOnlyError extends ApplyError {
  constructor(message: string) {
    super(message);
    this.name = 'ApplyReadOnlyError';
  }
}

export class ApplyProgramGuardError extends ApplyError {
  constructor(message: string) {
    super(message);
    this.name = 'ApplyProgramGuardError';
  }
}

export class ApplyAuthError extends ApplyError {
  readonly status?: number;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApplyAuthError';
    this.status = status;
  }
}

export class ApplyHttpError extends ApplyError {
  readonly status: number;
  readonly statusText: string;
  readonly method: string;
  readonly path: string;
  readonly responseBody?: string;

  constructor(params: {
    status: number;
    statusText: string;
    method: string;
    path: string;
    responseBody?: string;
    message?: string;
  }) {
    const defaultMessage = `SurveyMonkey Apply API ${params.method} ${params.path} failed with ${params.status} ${params.statusText}`;
    super(params.message ?? defaultMessage);
    this.name = 'ApplyHttpError';
    this.status = params.status;
    this.statusText = params.statusText;
    this.method = params.method;
    this.path = params.path;
    this.responseBody = params.responseBody;
  }
}
