import type { AppActions, AppView } from "../../lib/contracts";
import { moveQueuedMessage, removeQueuedMessage, steerQueuedMessage } from "../../lib/api";
import { prefillComposer } from "./Composer";

export function QueueDock({ view, actions }: { view: AppView; actions: AppActions }) {
  const queued = view.queue.filter((item) => item.status === "queued");
  if (queued.length === 0) return null;
  const sessionId = view.activeSessionId;
  const running = view.streaming.active || view.projection?.status === "running";
  const queuedIds = queued.map((item) => item.id);

  const steer = (messageId: string): void => {
    if (!sessionId) return;
    void steerQueuedMessage(sessionId, messageId).then((result) => {
      if (!result.ok) {
        actions.toast(
          result.status === 404
            ? "This server does not support queue actions yet. Restart subq web."
            : (result.error ?? "Failed to steer message"),
        );
        return;
      }
      if (!result.data?.steered) actions.toast("That message is no longer steerable.");
    });
  };

  const remove = (messageId: string): void => {
    if (!sessionId) return;
    void removeQueuedMessage(sessionId, messageId).then((result) => {
      if (!result.ok) {
        actions.toast(
          result.status === 404
            ? "This server does not support queue actions yet. Restart subq web."
            : (result.error ?? "Failed to remove message"),
        );
        return;
      }
      if (!result.data?.removed) actions.toast("That message is already running.");
    });
  };

  const move = (messageId: string, offset: number): void => {
    if (!sessionId) return;
    void moveQueuedMessage(sessionId, messageId, offset).then((result) => {
      if (!result.ok) actions.toast(result.error ?? "Failed to reorder message");
    });
  };

  const edit = (messageId: string): void => {
    const item = queued.find((entry) => entry.id === messageId);
    if (!item || !sessionId) return;
    void removeQueuedMessage(sessionId, messageId).then((result) => {
      if (!result.ok) {
        actions.toast(result.error ?? "Failed to take the message back");
        return;
      }
      if (!result.data?.removed) {
        actions.toast("That message is already running.");
        return;
      }
      prefillComposer(item.text);
      if (item.attachments && item.attachments.length > 0) {
        actions.toast("The attachments were not restored; add them again before sending.");
      }
    });
  };

  const clear = (): void => {
    if (!sessionId) return;
    void Promise.all(queued.map((item) => removeQueuedMessage(sessionId, item.id))).then((results) => {
      const failed = results.find((result) => !result.ok);
      if (failed) actions.toast(failed.error ?? "Failed to clear the queue");
    });
  };

  return (
    <div className="chat__queue" aria-label="Queued messages">
      <div className="chat__queue-head">
        <span>
          Queued ({queued.length}) · runs next
        </span>
        <button type="button" className="chat__queue-clear" onClick={clear}>
          Clear
        </button>
      </div>
      {queued.map((item) => {
        const position = queuedIds.indexOf(item.id);
        return (
          <div className="chat__queue-chip" key={item.id}>
            <span className="chat__queue-index">{position + 1}</span>
            <span className="chat__queue-text truncate" data-tip={item.text}>
              {item.text}
            </span>
            {item.attachments && item.attachments.length > 0 && (
              <span className="chat__queue-count">+{item.attachments.length}</span>
            )}
            <span className="chat__queue-actions">
              <button
                type="button"
                className="chat__queue-move"
                aria-label="Move earlier"
                title="Move earlier"
                disabled={position <= 0}
                onClick={() => move(item.id, -1)}
              >
                <svg className="icon" aria-hidden="true"><use href="#i-left" /></svg>
              </button>
              <button
                type="button"
                className="chat__queue-move"
                aria-label="Move later"
                title="Move later"
                disabled={position >= queuedIds.length - 1}
                onClick={() => move(item.id, 1)}
              >
                <svg className="icon" aria-hidden="true"><use href="#i-right" /></svg>
              </button>
              <button
                type="button"
                className="chat__queue-move"
                aria-label={`Take back and edit queued message: ${item.text}`}
                title="Take back and edit"
                onClick={() => edit(item.id)}
              >
                <svg className="icon" aria-hidden="true"><use href="#i-pencil" /></svg>
              </button>
              <button
                type="button"
                className="chat__queue-steer"
                aria-label={`Steer queued message: ${item.text}`}
                title="Stop the current step and send this now"
                disabled={!running}
                onClick={() => steer(item.id)}
              >
                Steer now
              </button>
              <button
                type="button"
                className="chat__queue-remove"
                aria-label={`Remove queued message: ${item.text}`}
                title="Remove from queue"
                onClick={() => remove(item.id)}
              >
                <svg className="icon" aria-hidden="true"><use href="#i-close" /></svg>
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}
