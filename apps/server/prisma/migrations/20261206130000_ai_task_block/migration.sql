-- Blocco del task AI: passo bloccato e causa (ai_fail | lock_expired |
-- max_rejects | no_repo), accanto a aiFailedAt / aiFailReason, e revoca del
-- passo in corso da parte di uno spostamento umano.
ALTER TABLE "Task" ADD COLUMN "aiFailStep" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiFailCause" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiRunRevokedAt" DATETIME;
