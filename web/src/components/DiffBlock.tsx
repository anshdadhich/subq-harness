import { useMemo, useState } from "react";
import "../styles/diff.css";

export type DiffRowKind = "add" | "del" | "hunk" | "ctx";

export interface DiffRow {
  kind: DiffRowKind;
  oldLine?: number;
  newLine?: number;
  sign: string;
  text: string;
}

export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("--- ") || raw.startsWith("+++ ") || raw.startsWith("\\")) continue;
    if (raw.startsWith("@@")) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      oldLine = match?.[1] ? Number(match[1]) : oldLine;
      newLine = match?.[2] ? Number(match[2]) : newLine;
      rows.push({ kind: "hunk", sign: "@@", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      rows.push({ kind: "add", newLine, sign: "+", text: raw.slice(1) });
      newLine++;
      continue;
    }
    if (raw.startsWith("-")) {
      rows.push({ kind: "del", oldLine, sign: "−", text: raw.slice(1) });
      oldLine++;
      continue;
    }
    rows.push({ kind: "ctx", oldLine, newLine, sign: " ", text: raw.startsWith(" ") ? raw.slice(1) : raw });
    oldLine++;
    newLine++;
  }
  return rows;
}

export interface DiffBlockProps {
  diff: string;
  path?: string;
  stats?: string;
  hideStats?: boolean;
  onCopy?: () => void;
  maxLines?: number;
}

export function DiffBlock({ diff, path, stats, hideStats = false, onCopy, maxLines }: DiffBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const overflow = maxLines !== undefined && rows.length > maxLines && !expanded;
  const shown = overflow ? rows.slice(0, maxLines) : rows;
  const additions = rows.filter((row) => row.kind === "add").length;
  const deletions = rows.filter((row) => row.kind === "del").length;

  return (
    <div className="udiff">
      {path || stats || onCopy ? (
        <div className="udiff__head">
          <span className="udiff__file">{path ?? "diff"}</span>
          <span className="udiff__meta">
            {hideStats ? null : stats ? (
              <span>{stats}</span>
            ) : (
              <span className="udiff__stats">
                <span className="udiff__add">+{additions}</span>
                <span className="udiff__del">−{deletions}</span>
              </span>
            )}
            {onCopy ? (
              <button type="button" className="udiff__copy" aria-label="Copy patch" onClick={onCopy}>
                <svg className="icon icon--sm" aria-hidden="true">
                  <use href="#i-copy" />
                </svg>
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
      <div className="udiff__code">
        {shown.map((row, index) => (
          <div key={index} className={`udiff__line is-${row.kind}`}>
            <span className="udiff__ln">{row.kind === "add" ? row.newLine : row.kind === "del" ? row.oldLine : (row.newLine ?? row.oldLine ?? "")}</span>
            <span className="udiff__sg">{row.sign}</span>
            <span className="udiff__text">{row.text || "\u00a0"}</span>
          </div>
        ))}
      </div>
      {overflow ? (
        <button type="button" className="udiff__more" onClick={() => setExpanded(true)}>
          Show all {rows.length} lines
        </button>
      ) : null}
    </div>
  );
}
