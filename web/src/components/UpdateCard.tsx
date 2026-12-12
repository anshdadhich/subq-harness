import { useEffect, useState } from "react";
import type { UpdateState } from "../lib/desktop";
import "../styles/update.css";

export function UpdateCard() {
  const updates = window.subq?.updates;
  const [state, setState] = useState<UpdateState | undefined>(undefined);
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!updates) return;
    void updates.getState().then(setState);
    return updates.onState(setState);
  }, [updates]);

  if (!updates || !state) return null;
  const status = state.status;
  if (status === "idle" || status === "none" || status === "checking") return null;
  const signature = `${status}:${state.version ?? ""}`;
  if (dismissed === signature && status !== "ready" && status !== "downloading") return null;

  const title =
    status === "available"
      ? "Update available"
      : status === "downloading"
        ? "Downloading update"
        : status === "ready"
          ? "Update ready"
          : "Update check failed";
  const detail =
    status === "available"
      ? `v${state.version ?? ""} is ready to download`
      : status === "downloading"
        ? `${state.percent ?? 0}%`
        : status === "ready"
          ? `Restart to install v${state.version ?? ""}`
          : (state.message ?? "Could not reach the update server");

  return (
    <div className={`update-card is-${status}`}>
      <div className="update-card__head">
        <span className="update-card__mark" aria-hidden="true">
          <svg className="icon" viewBox="0 0 16 16">
            <path d="M8 2.4v7.4M5 7l3 2.8L11 7M3 12.8h10" />
          </svg>
        </span>
        <span className="update-card__text">
          <b>{title}</b>
          <span className="truncate" title={detail}>
            {detail}
          </span>
        </span>
        {status !== "ready" && status !== "downloading" ? (
          <button
            type="button"
            className="update-card__close"
            aria-label="Dismiss update"
            onClick={() => setDismissed(signature)}
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <use href="#i-close" />
            </svg>
          </button>
        ) : null}
      </div>
      {status === "downloading" ? (
        <div
          className="update-card__meter"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.percent ?? 0}
        >
          <span style={{ width: `${state.percent ?? 0}%` }} />
        </div>
      ) : null}
      {status === "available" || status === "ready" || status === "error" ? (
        <div className="update-card__acts">
          {status === "available" ? (
            <button type="button" className="btn btn--sm btn--primary" onClick={() => void updates.download()}>
              Download
            </button>
          ) : null}
          {status === "ready" ? (
            <button type="button" className="btn btn--sm btn--primary" onClick={() => updates.install()}>
              Restart to update
            </button>
          ) : null}
          {status === "error" ? (
            <button type="button" className="btn btn--sm" onClick={() => void updates.check()}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default UpdateCard;
