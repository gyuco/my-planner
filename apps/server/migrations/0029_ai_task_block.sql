-- Migration D1 #29: blocco del task AI, passo bloccato e causa (ai_fail |
-- lock_expired | max_rejects | no_repo) e revoca del passo in corso da parte
-- di uno spostamento umano. Stessa modifica della migrazione
-- Prisma 20261206130000_ai_task_block.
ALTER TABLE "Task" ADD COLUMN "aiFailStep" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiFailCause" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiRunRevokedAt" DATETIME;
