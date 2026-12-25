export type ModelRunnerErrorCode =
  /** The file would not load as a session on the CPU. */
  | "SESSION_FAILED"
  /** An output is not the fp32 tensor the decode reads. */
  | "UNSUPPORTED_OUTPUT";

export class ModelRunnerError extends Error {
  readonly code: ModelRunnerErrorCode;

  constructor(code: ModelRunnerErrorCode, message: string) {
    super(message);
    this.name = "ModelRunnerError";
    this.code = code;
  }
}

export const isModelRunnerError = (error: unknown): error is ModelRunnerError =>
  error instanceof ModelRunnerError;
