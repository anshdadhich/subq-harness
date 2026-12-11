import type { PermissionMode } from "@harness/protocol";

export interface AccessLevel {
  id: PermissionMode;
  icon: string;
  label: string;
  description: string;
  hint: string;
}

export const ACCESS_LEVELS: AccessLevel[] = [
  {
    id: "ask",
    icon: "i-alert",
    label: "Ask first",
    description: "Ask before every edit and risky command",
    hint: "Asks before every edit and before risky shell commands. Safe reads run freely.",
  },
  {
    id: "auto",
    icon: "i-pencil",
    label: "Accept edits",
    description: "Edits files and runs tests automatically",
    hint: "Edits files and runs tests automatically, still asks for risky commands.",
  },
  {
    id: "full",
    icon: "i-zap",
    label: "Full access",
    description: "Runs everything without asking",
    hint: "Runs everything without asking.",
  },
];
