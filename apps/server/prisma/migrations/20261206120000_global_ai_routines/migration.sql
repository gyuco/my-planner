-- Routine AI globali (una per passo) e storico delle sessioni dei task.
-- La configurazione della routine per progetto sparisce (le routine per
-- progetto non hanno un passo: non si migrano). Stessa SQL della migrazione
-- D1 0028_global_ai_routines.sql.
CREATE TABLE "AiRoutine" (
    "step" TEXT NOT NULL PRIMARY KEY,
    "routineId" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "lastFiredAt" DATETIME,
    "lastError" TEXT,
    "lastSessionUrl" TEXT,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "AiSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "sessionUrl" TEXT,
    "firedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT,
    "closedAt" DATETIME,
    CONSTRAINT "AiSession_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AiSession_taskId_idx" ON "AiSession"("taskId");

ALTER TABLE "Task" ADD COLUMN "aiBranch" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiPrUrl" TEXT;

ALTER TABLE "Task" DROP COLUMN "aiDispatchedStep";
ALTER TABLE "Task" DROP COLUMN "aiDispatchedAt";
ALTER TABLE "Task" DROP COLUMN "aiSessionUrl";

ALTER TABLE "Project" DROP COLUMN "aiRoutineId";
ALTER TABLE "Project" DROP COLUMN "aiRoutineTokenEncrypted";
ALTER TABLE "Project" DROP COLUMN "aiRoutineLastFiredAt";
ALTER TABLE "Project" DROP COLUMN "aiRoutineLastError";
ALTER TABLE "Project" DROP COLUMN "aiRoutineLastSessionUrl";
