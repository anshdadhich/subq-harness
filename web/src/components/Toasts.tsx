import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";

export type ToastTone = "default" | "ok" | "danger";

interface ToastEntry {
  id: number;
  text: string;
  tone: ToastTone;
  detail?: string;
}

interface ToastContextValue {
  toast(text: string, tone?: ToastTone, detail?: string): void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

let nextToastId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((entry) => entry.id !== id));
  }, []);

  const toast = useCallback((text: string, tone: ToastTone = "default", detail?: string) => {
    const id = ++nextToastId;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone, ...(detail ? { detail } : {}) }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((entry) => entry.id !== id));
    }, 4200);
  }, []);

  const value = useMemo<ToastContextValue>(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        <AnimatePresence initial={false}>
          {toasts.map((entry) => (
            <motion.div
              key={entry.id}
              layout
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16, ease: [0.3, 0.7, 0.2, 1] }}
              className={`toast${entry.tone === "ok" ? " toast--ok" : entry.tone === "danger" ? " toast--danger" : ""}`}
            >
              <div className="toast__body">
                <div className="toast__title">{entry.text}</div>
                {entry.detail ? <div className="toast__preview">{entry.detail}</div> : null}
              </div>
              <button type="button" className="toast__pin" aria-label="Dismiss notification" onClick={() => dismiss(entry.id)}>
                <svg className="icon" aria-hidden="true">
                  <use href="#i-pin" />
                </svg>
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return context;
}
