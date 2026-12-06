-- Migration D1 #30: domande del triage (ai_ask): commenti tipizzati (kind,
-- structured, autore) e stato di attesa della risposta sul task. Stessa
-- modifica della migrazione Prisma 20261206150000_ai_ask.
ALTER TABLE "Comment" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'comment';
ALTER TABLE "Comment" ADD COLUMN "structured" TEXT;
ALTER TABLE "Comment" ADD COLUMN "authorId" TEXT;
ALTER TABLE "Comment" ADD COLUMN "authorRole" TEXT;

ALTER TABLE "Task" ADD COLUMN "aiWaitingCommentId" TEXT;
ALTER TABLE "Task" ADD COLUMN "aiWaitingRound" INTEGER;
ALTER TABLE "Task" ADD COLUMN "aiAskedAt" DATETIME;
ALTER TABLE "Task" ADD COLUMN "aiAskRounds" INTEGER NOT NULL DEFAULT 0;
