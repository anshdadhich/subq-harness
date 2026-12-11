import { useEffect, useId, useRef, useState } from "react";
import type mermaid from "mermaid";
import { CopyButton } from "./ToolCard";

type MermaidApi = typeof mermaid;

let mermaidLoader: Promise<MermaidApi> | undefined;

function loadMermaid(): Promise<MermaidApi> {
  mermaidLoader ??= import("mermaid").then((module) => {
    const mermaid = module.default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "neutral",
      fontFamily: "Inter, system-ui, sans-serif",
    });
    return mermaid;
  });
  return mermaidLoader;
}

export function MermaidBlock({ code }: { code: string }) {
  const reactId = useId();
  const renders = useRef(0);
  const [svg, setSvg] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    renders.current += 1;
    const id = `mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}-${renders.current}`;
    setSvg(undefined);
    setFailed(false);
    void loadMermaid()
      .then((mermaid) => mermaid.render(id, code))
      .then((result) => {
        if (!cancelled) setSvg(result.svg);
      })
      .catch(() => {
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [code, reactId]);

  if (failed) {
    return (
      <div className="code md-codeblock">
        <div className="code__head">
          <span>mermaid</span>
          <span className="grow" />
          <CopyButton text={code} label="Copy diagram" />
        </div>
        <pre className="code__body">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="md-mermaid is-loading" aria-busy="true">
        <pre>{code}</pre>
      </div>
    );
  }

  return (
    <div className="md-mermaid">
      <div className="md-mermaid__bar">
        <span>mermaid</span>
        <CopyButton text={code} label="Copy diagram" />
      </div>
      <div className="md-mermaid__body" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
