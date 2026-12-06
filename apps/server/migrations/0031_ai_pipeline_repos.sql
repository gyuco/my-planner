-- Migration D1 #31: modalita' dei passi AI, preset del progetto e piu'
-- repository per progetto. Stessa modifica della migrazione Prisma
-- 20261206160000_ai_pipeline_repos.
ALTER TABLE "Task" ADD COLUMN "aiPipeline" TEXT NOT NULL DEFAULT '{"triage":"off","coder":"off","reviewer":"off"}';
UPDATE "Task" SET "aiPipeline" =
  '{"triage":"' || (CASE WHEN (',' || "aiSteps" || ',') LIKE '%,triage,%' THEN 'auto' ELSE 'off' END) ||
  '","coder":"' || (CASE WHEN (',' || "aiSteps" || ',') LIKE '%,coder,%' THEN 'auto' ELSE 'off' END) ||
  '","reviewer":"' || (CASE WHEN (',' || "aiSteps" || ',') LIKE '%,reviewer,%' THEN 'auto' ELSE 'off' END) || '"}';

ALTER TABLE "Project" ADD COLUMN "repos" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "Project" ADD COLUMN "aiPreset" TEXT;
UPDATE "Project" SET "repos" = '[{"repo":"' || substr("repoUrl", 20) || '","primary":true}]'
  WHERE "repoUrl" LIKE 'https://github.com/%/%';
