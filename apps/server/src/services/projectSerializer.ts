import { AI_PRESETS, type AiPreset, type ProjectRepo } from "@my-planner/core";

/**
 * Repository del progetto da Project.repos (JSON). Se la colonna e' vuota ma
 * c'e' repoUrl (righe scritte senza repos), il repoUrl e' l'unico repo,
 * primary. L'ordine e' quello salvato.
 */
export function parseProjectRepos(json: string | null | undefined, repoUrl?: string | null): ProjectRepo[] {
  let repos: ProjectRepo[] = [];
  try {
    const raw = JSON.parse(json || "[]");
    if (Array.isArray(raw)) {
      repos = raw
        .filter((r) => r && typeof r.repo === "string")
        .map((r) => ({ repo: String(r.repo), primary: r.primary === true }));
    }
  } catch {
    repos = [];
  }
  if (repos.length === 0) {
    const match = repoUrl?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)$/);
    if (match) repos = [{ repo: match[1], primary: true }];
  }
  return repos;
}

/** Preset AI del progetto salvato, null se assente o non valido. */
export function parseAiPreset(value: string | null | undefined): AiPreset | null {
  return (AI_PRESETS as readonly string[]).includes(value ?? "") ? (value as AiPreset) : null;
}

/**
 * Progetto come esposto da REST e MCP. Le colonne interne non escono mai dal server: qui si sceglie
 * esplicitamente cosa esporre.
 */
export function serializeProject<T extends {
  id: string;
  name: string;
  archived: boolean;
  createdAt: Date;
  repoUrl?: string | null;
  groupName?: string | null;
  repos?: string | null;
  aiPreset?: string | null;
}>(row: T) {
  return {
    id: row.id,
    name: row.name,
    archived: row.archived,
    createdAt: row.createdAt,
    repoUrl: row.repoUrl ?? null,
    groupName: row.groupName ?? null,
    repos: parseProjectRepos(row.repos, row.repoUrl),
    aiPreset: parseAiPreset(row.aiPreset),
  };
}
