export type UpdateStatus = "idle" | "checking" | "available" | "downloading" | "ready" | "none" | "error";

export interface UpdateState {
  status: UpdateStatus;
  version?: string;
  percent?: number;
  message?: string;
}

export interface DesktopUpdates {
  getState(): Promise<UpdateState>;
  check(): Promise<void>;
  download(): Promise<void>;
  install(): void;
  onState(handler: (state: UpdateState) => void): () => void;
}

export interface DesktopBridge {
  pickFolder?: () => Promise<string | undefined>;
  setTheme?: (theme: "light" | "dark") => Promise<void>;
  updates?: DesktopUpdates;
}

declare global {
  interface Window {
    subq?: DesktopBridge;
  }
}
