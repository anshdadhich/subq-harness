export class HarnessError extends Error {
  readonly code: string;

  constructor(message: string, code = "HARNESS_ERROR", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "HarnessError";
    this.code = code;
  }
}

export class LlmCallError extends HarnessError {
  constructor(message: string, code = "LLM_ERROR") {
    super(message, code);
    this.name = "LlmCallError";
  }
}

export class AbortedError extends HarnessError {
  constructor(message = "Aborted") {
    super(message, "ABORTED");
    this.name = "AbortedError";
  }
}
