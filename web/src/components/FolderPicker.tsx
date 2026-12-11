import { useCallback, useEffect, useState } from "react";
import type { DirListing } from "@harness/protocol";
import { listDirectories } from "../lib/api";

declare global {
  interface Window {
    subq?: { pickFolder?: () => Promise<string | undefined> };
  }
}

export interface FolderPickerProps {
  initialPath?: string;
  onSelect(path: string): void;
  onClose(): void;
}

export function FolderPicker({ initialPath, onSelect, onClose }: FolderPickerProps) {
  const [listing, setListing] = useState<DirListing | undefined>(undefined);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [selectedPath, setSelectedPath] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);

  const navigate = useCallback((target?: string, allowFallback = true): void => {
    setLoading(true);
    setError(undefined);
    void listDirectories(target).then((result) => {
      setLoading(false);
      if (!result.ok || !result.data) {
        setError(result.error ?? "Could not open that folder");
        if (target && allowFallback) navigate(undefined, false);
        return;
      }
      setListing(result.data);
      setSelectedPath(undefined);
      setPathInput(result.data.path);
    });
  }, []);

  useEffect(() => {
    navigate(initialPath);
  }, [initialPath, navigate]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const dirs = listing?.dirs ?? [];
  const selectedName = selectedPath ? dirs.find((dir) => dir.path === selectedPath)?.name : undefined;

  return (
    <div className="backdrop" role="presentation" onClick={onClose}>
      <div
        className="dialog dialog--sm folder-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog__header">
          <h2 className="dialog__title" id="folder-picker-title">
            Open a project folder
          </h2>
        </div>
        <div className="dialog__body">
          <form
            className="folder-picker__path"
            onSubmit={(event) => {
              event.preventDefault();
              if (pathInput.trim()) navigate(pathInput.trim());
            }}
          >
            <button
              type="button"
              className="btn btn--ghost btn--icon"
              aria-label="Parent folder"
              disabled={!listing?.parent}
              onClick={() => listing?.parent && navigate(listing.parent)}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M9.5 4.5 6 8l3.5 3.5" />
              </svg>
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--icon"
              aria-label="Home folder"
              title="Home folder"
              disabled={!listing?.home}
              onClick={() => listing?.home && navigate(listing.home)}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2.8 7.2 8 2.4l5.2 4.8M4.2 6.2v6.4c0 .44.36.8.8.8h6c.44 0 .8-.36.8-.8V6.2" />
              </svg>
            </button>
            <input
              className="input input--sm input--well folder-picker__input"
              value={pathInput}
              aria-label="Folder path"
              spellCheck={false}
              autoFocus
              onChange={(event) => setPathInput(event.target.value)}
            />
            <button type="submit" className="btn btn--sm">
              Go
            </button>
            {window.subq?.pickFolder ? (
              <button
                type="button"
                className="btn btn--sm"
                title="Open the system folder chooser"
                onClick={() => {
                  void window.subq?.pickFolder?.().then((folder) => {
                    if (folder) navigate(folder);
                  });
                }}
              >
                Browse…
              </button>
            ) : null}
          </form>

          {error && (
            <p className="folder-picker__error" role="alert">
              {error}
            </p>
          )}

          <ul className="folder-picker__list" aria-label="Folders" aria-busy={loading}>
            {loading ? (
              <li className="folder-picker__empty">Loading…</li>
            ) : dirs.length === 0 ? (
              <li className="folder-picker__empty">No subfolders</li>
            ) : (
              dirs.map((dir) => (
                <li key={dir.path}>
                  <div className={`folder-picker__row${selectedPath === dir.path ? " is-selected" : ""}`}>
                    <button
                      type="button"
                      className="folder-picker__pick"
                      title={dir.path}
                      aria-pressed={selectedPath === dir.path}
                      onClick={() => setSelectedPath(dir.path)}
                      onDoubleClick={() => navigate(dir.path)}
                    >
                      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                        <use href="#i-folder" />
                      </svg>
                      <span className="truncate">{dir.name}</span>
                    </button>
                    <button
                      type="button"
                      className="folder-picker__open"
                      aria-label={`Open folder ${dir.name}`}
                      title="Open folder"
                      onClick={() => navigate(dir.path)}
                    >
                      <svg className="icon folder-picker__chev" viewBox="0 0 16 16" aria-hidden="true">
                        <use href="#i-chevron" />
                      </svg>
                    </button>
                  </div>
                </li>
              ))
            )}
          </ul>
        </div>
        <div className="dialog__footer">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!listing}
            title={selectedPath ?? listing?.path}
            onClick={() => {
              const folder = selectedPath ?? listing?.path;
              if (folder) onSelect(folder);
            }}
          >
            {selectedName ? `Use ${selectedName}` : "Use this folder"}
          </button>
        </div>
      </div>
    </div>
  );
}
