import { useState } from "react";
import type { ToolInfo, ViewProps } from "../../lib/contracts";
import "../../styles/views.css";

const SOURCE_LABEL: Record<ToolInfo["source"], string> = {
  builtin: "Built-in",
  mcp: "MCP",
  plugin: "Plugin",
};

const MCP_STATUS: Record<"connected" | "error" | "disabled", { dot: string; label: string }> = {
  connected: { dot: "status--ok", label: "Connected" },
  error: { dot: "status--danger", label: "Error" },
  disabled: { dot: "status--idle", label: "Disabled" },
};

export function ToolsView({ view, actions }: ViewProps) {
  const tools = view.workspace?.tools ?? [];
  const mcp = view.workspace?.mcp ?? [];
  const skills = view.workspace?.skills ?? [];
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reloading, setReloading] = useState(false);
  const enabledCount = tools.filter((tool) => tool.enabled).length;

  function toggleSchema(name: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function reloadMcp() {
    setReloading(true);
    try {
      await actions.reloadMcp();
      actions.toast("MCP servers reloaded");
    } catch (cause) {
      actions.toast(cause instanceof Error ? cause.message : "Could not reload MCP servers");
    } finally {
      setReloading(false);
    }
  }

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Tools</h2>
          <p className="view__sub">Capabilities available to the agent in this workspace.</p>
        </div>
        <span className="badge num">
          {enabledCount} of {tools.length} enabled
        </span>
      </header>

      <section className="view__section" aria-label="Tools">
        <div className="section-head">
          <h2>Tool registry</h2>
          <span className="section-sub">Toggle a tool to include or exclude it from the next turn.</span>
        </div>
        {tools.length === 0 ? (
          <div className="empty">
            <span className="empty__icon" aria-hidden="true">
              <svg className="icon" viewBox="0 0 16 16">
                <path d="M6 2.2v2.6M10 2.2v2.6M4.3 4.8h7.4v2.4a3.7 3.7 0 0 1-7.4 0V4.8ZM8 10.9v3" />
              </svg>
            </span>
            <span className="empty__title">No tools available</span>
            <p className="empty__text">Tools registered by the runtime, MCP servers, or plugins appear here.</p>
          </div>
        ) : (
          <div className="tools-grid">
            {tools.map((tool) => {
              const open = expanded.has(tool.name);
              return (
                <article className="card tool-card" key={tool.name}>
                  <div className="tool-card__head">
                    <span className="tool-card__name grow" title={tool.name}>
                      {tool.name}
                    </span>
                    <span className={`badge ${tool.source === "mcp" ? "badge--mcp" : tool.source === "plugin" ? "badge--plugin" : ""}`}>
                      {SOURCE_LABEL[tool.source]}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      className="switch"
                      aria-checked={tool.enabled}
                      aria-label={`${tool.enabled ? "Disable" : "Enable"} ${tool.name}`}
                      onClick={() => actions.setToolEnabled(tool.name, !tool.enabled)}
                    />
                  </div>
                  <p className="tool-card__desc">{tool.description || "No description provided."}</p>
                  <div className="tool-card__foot">
                    {tool.server ? <span className="badge">via {tool.server}</span> : null}
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      aria-expanded={open}
                      onClick={() => toggleSchema(tool.name)}
                    >
                      {open ? "Hide schema" : "Schema"}
                    </button>
                  </div>
                  {open ? (
                    <pre className="tool-card__schema">{JSON.stringify(tool.parameters, null, 2)}</pre>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="view__section" aria-label="MCP servers">
        <div className="section-head">
          <h2>MCP servers</h2>
          <button className="btn btn--sm" type="button" onClick={() => void reloadMcp()} disabled={reloading}>
            {reloading ? "Reloading…" : "Reload"}
          </button>
        </div>
        {mcp.length === 0 ? (
          <div className="empty empty--compact">
            <span className="empty__title">No MCP servers configured</span>
            <p className="empty__text">Connect a server in the workspace config to expose its tools here.</p>
          </div>
        ) : (
          <div className="card-list">
            {mcp.map((server) => {
              const status = MCP_STATUS[server.status];
              return (
                <div className="card card--pad-sm mcp-row" key={server.name}>
                  <div className="mcp-row__head">
                    <span className={`status ${status.dot}`}>
                      <span className="status-dot" aria-hidden="true" />
                      <span className="mcp-row__name">{server.name}</span>
                    </span>
                    <span className="badge num">
                      {server.toolCount} {server.toolCount === 1 ? "tool" : "tools"}
                    </span>
                    <span className="mcp-row__state">{status.label}</span>
                  </div>
                  {server.error ? <p className="mcp-row__error">{server.error}</p> : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="view__section" aria-label="Skills">
        <div className="section-head">
          <h2>Skills</h2>
          <span className="section-sub">{skills.length} available</span>
        </div>
        {skills.length === 0 ? (
          <div className="empty empty--compact">
            <span className="empty__title">No skills installed</span>
            <p className="empty__text">Skills discovered from the project and user directories appear here.</p>
          </div>
        ) : (
          <div className="card-list">
            {skills.map((skill) => (
              <div className="card card--pad-sm skill-row" key={`${skill.source}:${skill.path}`}>
                <div className="skill-row__head">
                  <span className="skill-row__name">{skill.name}</span>
                  <span className="badge">{skill.source}</span>
                </div>
                <p className="skill-row__desc">{skill.description}</p>
                <span className="skill-row__path mono" title={skill.path}>
                  {skill.path}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
