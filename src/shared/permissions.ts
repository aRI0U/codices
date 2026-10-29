import type { ApprovalMode } from "./types.ts";

export const APPROVAL_MODES = new Set<ApprovalMode>(["ask", "auto", "full", "read-only"]);

export function approvalPreset(mode: ApprovalMode, cwd: string) {
  const sandbox = mode === "full"
    ? "danger-full-access" as const
    : mode === "read-only"
    ? "read-only" as const
    : "workspace-write" as const;
  const sandboxPolicy = mode === "full"
    ? { type: "dangerFullAccess" as const }
    : mode === "read-only"
    ? { type: "readOnly" as const, networkAccess: false }
    : {
      type: "workspaceWrite" as const,
      writableRoots: [cwd],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    };
  return {
    sandbox,
    sandboxPolicy,
    approvalPolicy: mode === "full" ? "never" as const : "on-request" as const,
    approvalsReviewer: mode === "auto" ? "auto_review" as const : "user" as const,
  };
}
