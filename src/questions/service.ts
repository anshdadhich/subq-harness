import type { QuestionRequest, QuestionService } from "../core/contracts.js";
import { deferred, type Deferred } from "../shared/deferred.js";

const ANSWER_TIMEOUT_MS = 30 * 60_000;

export class QuestionServiceImpl implements QuestionService {
  private readonly pending = new Map<string, Deferred<string[] | undefined>>();
  private available = false;

  setAnswerAvailable(available: boolean): void {
    this.available = available;
  }

  request(request: QuestionRequest): Promise<string[] | undefined> {
    if (!this.available) return Promise.resolve(undefined);
    const handle = deferred<string[] | undefined>();
    this.pending.set(request.questionId, handle);
    const timer = setTimeout(() => handle.resolve(undefined), ANSWER_TIMEOUT_MS);
    request.signal?.addEventListener("abort", () => handle.resolve(undefined), { once: true });
    return handle.promise.finally(() => {
      clearTimeout(timer);
      this.pending.delete(request.questionId);
    });
  }

  answer(questionId: string, answers: string[]): boolean {
    const handle = this.pending.get(questionId);
    if (!handle || handle.settled) return false;
    handle.resolve(answers);
    return true;
  }
}
