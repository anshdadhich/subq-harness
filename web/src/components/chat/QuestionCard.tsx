import { useState } from "react";
import type { QuestionView } from "@harness/core/projection";
import type { AppActions } from "../../lib/contracts";

interface QuestionCardProps {
  question: QuestionView;
  actions: Pick<AppActions, "answerQuestion">;
}

export function QuestionCard({ question, actions }: QuestionCardProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const pick = (option: string): void => {
    setCustom("");
    if (question.multiple) {
      setSelected((current) =>
        current.includes(option) ? current.filter((entry) => entry !== option) : [...current, option],
      );
    } else {
      setSelected([option]);
    }
  };

  const answers = custom.trim() ? [custom.trim()] : selected;
  const canSubmit = answers.length > 0 && !busy && !done;

  const submit = (): void => {
    if (!canSubmit) return;
    setBusy(true);
    void actions.answerQuestion(question.questionId, answers).then((ok) => {
      setBusy(false);
      if (ok) setDone(true);
    });
  };

  return (
    <section className={`question${done ? " is-done" : ""}${collapsed ? " is-collapsed" : ""}`} aria-label="Question from the agent">
      <header className="question__head">
        <span className="question__icon" aria-hidden="true">
          <svg className="icon" viewBox="0 0 16 16">
            <path d="M6.1 6.1a1.9 1.9 0 1 1 2.6 1.75c-.5.2-.7.5-.7 1v.3" />
            <circle cx="8" cy="11.9" r=".6" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <div className="question__title">
          {question.header && <span className="question__kicker">{question.header}</span>}
          <b>{question.question}</b>
        </div>
        <button
          type="button"
          className="question__collapse"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand question" : "Collapse question"}
          title={collapsed ? "Expand" : "Collapse"}
          onClick={() => setCollapsed((value) => !value)}
        >
          <svg className={`icon icon--sm question__chevron${collapsed ? "" : " is-open"}`} viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6.5 4.5 10 8l-3.5 3.5" />
          </svg>
        </button>
      </header>
      <div className={`question__body${collapsed ? "" : " is-open"}`} inert={collapsed} aria-hidden={collapsed}>
        <div className="question__body-inner">
          <div className="question__options" role="group" aria-label="Answers">
            {question.options.map((option) => {
              const active = selected.includes(option);
              return (
                <button
                  key={option}
                  type="button"
                  className={`question__option${active ? " is-selected" : ""}`}
                  aria-pressed={active}
                  disabled={busy || done}
                  onClick={() => pick(option)}
                >
                  <span className={`question__dot${question.multiple ? " is-square" : ""}`} aria-hidden="true" />
                  {option}
                </button>
              );
            })}
          </div>
          <div className="question__custom">
            <input
              className="input input--sm input--well"
              value={custom}
              placeholder="Or type your own answer"
              disabled={busy || done}
              onChange={(event) => {
                const value = event.target.value;
                setCustom(value);
                if (value.trim()) setSelected([]);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") submit();
              }}
            />
            <button type="button" className="btn btn--primary btn--sm" disabled={!canSubmit} onClick={submit}>
              {done ? "Answered" : busy ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
