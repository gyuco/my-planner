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
}>(row: T) {
  return {
    id: row.id,
    name: row.name,
    archived: row.archived,
    createdAt: row.createdAt,
    repoUrl: row.repoUrl ?? null,
    groupName: row.groupName ?? null,
  };
}
