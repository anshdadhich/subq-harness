import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

export type ToastTone = "default" | "ok" | "danger";

interface ToastEntry {
  id: number;
  text: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast(text: string, tone?: ToastTone): void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

let nextToastId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);

  const toast = useCallback((text: string, tone: ToastTone = "default") => {
    const id = ++nextToastId;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((entry) => entry.id !== id));
    }, 3200);
  }, []);

  const value = useMemo<ToastContextValue>(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((entry) => (
          <div
            key={entry.id}
            className={`toast${entry.tone === "ok" ? " toast--ok" : entry.tone === "danger" ? " toast--danger" : ""}`}
          >
            {entry.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return context;
}
