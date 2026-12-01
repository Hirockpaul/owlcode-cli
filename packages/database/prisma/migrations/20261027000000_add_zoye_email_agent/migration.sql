BEGIN;

CREATE TABLE "EmailDraft" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "currentVersion" INTEGER NOT NULL DEFAULT 1, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "EmailDraft_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailDraftVersion" (
  "id" TEXT NOT NULL, "draftId" TEXT NOT NULL, "version" INTEGER NOT NULL,
  "to" TEXT[], "cc" TEXT[], "subject" TEXT NOT NULL, "bodyText" TEXT NOT NULL,
  "bodyHtml" TEXT, "replyToMessageId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailDraftVersion_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailApproval" (
  "id" TEXT NOT NULL, "versionId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "revokedAt" TIMESTAMP(3),
  CONSTRAINT "EmailApproval_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailExecution" (
  "id" TEXT NOT NULL, "versionId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'SUBMITTING',
  "providerMessageId" TEXT, "errorCode" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "EmailExecution_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailMessage" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "providerEmailId" TEXT NOT NULL,
  "providerEventId" TEXT NOT NULL, "direction" TEXT NOT NULL DEFAULT 'INBOUND',
  "status" TEXT NOT NULL DEFAULT 'RECEIVED', "sender" TEXT NOT NULL, "to" TEXT[], "cc" TEXT[],
  "subject" TEXT NOT NULL, "bodyText" TEXT, "bodyHtml" TEXT, "messageId" TEXT,
  "attachmentMetadata" JSONB, "receivedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailAuditLog" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "draftId" TEXT, "action" TEXT NOT NULL,
  "metadata" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmailDraft_userId_status_updatedAt_idx" ON "EmailDraft"("userId", "status", "updatedAt");
CREATE UNIQUE INDEX "EmailDraftVersion_draftId_version_key" ON "EmailDraftVersion"("draftId", "version");
CREATE INDEX "EmailDraftVersion_draftId_createdAt_idx" ON "EmailDraftVersion"("draftId", "createdAt");
CREATE UNIQUE INDEX "EmailApproval_versionId_key" ON "EmailApproval"("versionId");
CREATE INDEX "EmailApproval_userId_approvedAt_idx" ON "EmailApproval"("userId", "approvedAt");
CREATE UNIQUE INDEX "EmailExecution_versionId_key" ON "EmailExecution"("versionId");
CREATE UNIQUE INDEX "EmailExecution_idempotencyKey_key" ON "EmailExecution"("idempotencyKey");
CREATE UNIQUE INDEX "EmailExecution_providerMessageId_key" ON "EmailExecution"("providerMessageId");
CREATE INDEX "EmailExecution_userId_createdAt_idx" ON "EmailExecution"("userId", "createdAt");
CREATE UNIQUE INDEX "EmailMessage_providerEmailId_key" ON "EmailMessage"("providerEmailId");
CREATE UNIQUE INDEX "EmailMessage_providerEventId_key" ON "EmailMessage"("providerEventId");
CREATE INDEX "EmailMessage_userId_receivedAt_idx" ON "EmailMessage"("userId", "receivedAt");
CREATE INDEX "EmailAuditLog_userId_createdAt_idx" ON "EmailAuditLog"("userId", "createdAt");
CREATE INDEX "EmailAuditLog_draftId_createdAt_idx" ON "EmailAuditLog"("draftId", "createdAt");

ALTER TABLE "EmailDraftVersion" ADD CONSTRAINT "EmailDraftVersion_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "EmailDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailApproval" ADD CONSTRAINT "EmailApproval_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "EmailDraftVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailExecution" ADD CONSTRAINT "EmailExecution_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "EmailDraftVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmailAuditLog" ADD CONSTRAINT "EmailAuditLog_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "EmailDraft"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
