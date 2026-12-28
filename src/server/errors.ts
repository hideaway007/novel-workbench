import { z } from 'zod';
import { ErrorCode } from '../shared/contracts.js';

export type ErrorCodeType = z.infer<typeof ErrorCode>;

const STATUS_BY_CODE: Record<ErrorCodeType, number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  VERSION_CONFLICT: 409,
  JOB_RUNNING: 409,
  PREVIOUS_CHAPTER_OPEN: 409,
  PUBLISHED_LOCKED: 409,
  UNRESOLVED_BLOCKERS: 409,
  UNDECIDED_FACTS: 409,
  MODEL_NOT_CONFIGURED: 400,
  MODEL_AUTH: 502,
  MODEL_RATE_LIMIT: 502,
  MODEL_TIMEOUT: 502,
  MODEL_REFUSED: 502,
  MODEL_BAD_OUTPUT: 502,
  MODEL_TRUNCATED: 502,
  BUDGET_EXCEEDED: 409,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCodeType;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCodeType, message: string, details: unknown = null) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS_BY_CODE[code] ?? 500;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function statusForCode(code: ErrorCodeType): number {
  return STATUS_BY_CODE[code] ?? 500;
}
