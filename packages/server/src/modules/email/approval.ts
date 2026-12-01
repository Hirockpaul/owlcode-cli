export type ApprovalState = {
  userId: string;
  revokedAt: Date | null;
} | null | undefined;

export function isApprovedCurrentVersion(params: {
  ownerUserId: string;
  currentVersion: number;
  version: number;
  approval: ApprovalState;
}) {
  return params.version === params.currentVersion &&
    params.approval?.userId === params.ownerUserId &&
    params.approval.revokedAt === null;
}

export function executionDisposition(status: string | null | undefined) {
  if (status === "SUBMITTED") return "already-submitted" as const;
  if (status === "SUBMITTING" || status === "UNCERTAIN") return "blocked" as const;
  return "retryable" as const;
}

