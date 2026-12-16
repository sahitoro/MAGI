import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Read side of the index magi/memory-daemon builds over the vault's `magi/` folder.
 * Visibility is enforced here: the caller's project comes from where the server was started,
 * never from tool arguments.
 */
export interface VaultHit {
  readonly path: string;
  readonly title: string;
  readonly status: string;
  readonly lines: { line: number; text: string }[];
}

const fold = (path: string) => {
  const full = resolve(path);
  return process.platform === "win32" ? full.toLowerCase() : full;
};

function mainWorktree(cwd: string): string | undefined {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const marker = resolve(dir, ".git");
    if (existsSync(marker)) {
      try {
        if (!statSync(marker).isFile()) return;
        const pointer = /^gitdir: (.+)$/m.exec(readFileSync(marker, "utf8"))?.[1];
        if (!pointer) return;
        const admin = resolve(dir, pointer.trim());
        const common = resolve(admin, readFileSync(resolve(admin, "commondir"), "utf8").trim());
        // Require Git's reverse pointer before granting project visibility.
        const backlink = readFileSync(resolve(admin, "gitdir"), "utf8").trim();
        if (fold(realpathSync(resolve(admin, backlink))) !== fold(realpathSync(marker)) ||
            fold(dirname(admin)) !== fold(resolve(common, "worktrees"))) return;
        return fold(dirname(common));
      } catch { return; }
    }
    if (dirname(dir) === dir) return;
  }
}

const VISIBLE = "(visibility = 'shared' or (visibility = 'project' and project in (?, ?)))";

export function openVaultIndex(indexPath: string, cwd: string) {
  const query = <T>(run: (db: DatabaseSync, project: string, legacy: string) => T, empty: T): T => {
    if (!existsSync(indexPath)) return empty;
    const db = new DatabaseSync(indexPath, { readOnly: true });
    try {
      const here = fold(cwd);
      const projects = (db.prepare("select root, key from projects").all() as { root: string; key: string }[])
        .map(({ root, key }) => ({ root: fold(root), key }))
        .sort((a, b) => b.root.length - a.root.length);
      const find = (path: string) => projects.find(({ root }) => path === root || path.startsWith(root + sep));
      const match = find(here) ?? find(mainWorktree(cwd) ?? "");
      // Outside every known project only shared notes are visible.
      const project = match?.key ?? "\0";
      const base = match && basename(match.root);
      const unique = base && projects.filter(p => basename(p.root) === base).length === 1;
      const legacy = unique && project.toLowerCase().startsWith(base.toLowerCase() + "-")
        ? project.slice(0, base.length) : project;
      return run(db, project, legacy);
    } finally {
      db.close();
    }
  };

  return {
    search(text: string, limit: number): VaultHit[] {
      const terms = text.toLowerCase().split(/\s+/).filter(Boolean);
      if (terms.length === 0) return [];
      // The trigram index cannot match words shorter than three characters (common in Japanese).
      const indexed = terms.every((term) => [...term].length >= 3);
      const condition = indexed
        ? "docs match ?"
        : terms.map(() => "(title || char(10) || body) like ? escape '\\'").join(" and ");
      const values = indexed
        ? [terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" ")]
        : terms.map((term) => `%${term.replace(/[\\%_]/g, "\\$&")}%`);
      return query((db, project, legacy) => {
        const rows = db
          .prepare(
            `select path, title, status, body from docs where ${condition} and ${VISIBLE}` +
              `${indexed ? " order by rank" : ""} limit ?`,
          )
          .all(...values, project, legacy, limit) as { path: string; title: string; status: string; body: string }[];
        return rows.map(({ path, title, status, body }) => ({
          path,
          title,
          status,
          lines: body
            .split(/\r?\n/)
            .map((line, index) => ({ line: index + 1, text: line.slice(0, 300) }))
            .filter((line) => terms.some((term) => line.text.toLowerCase().includes(term)))
            .slice(0, 5),
        }));
      }, []);
    },
    read(path: string): string {
      const body = query(
        (db, project, legacy) =>
          (db.prepare(`select body from docs where path = ? and ${VISIBLE}`).get(path, project, legacy) as
            | { body: string }
            | undefined)?.body,
        undefined,
      );
      if (body === undefined) throw new Error(`見つかりません: ${path}`);
      return body;
    },
    list(): { path: string; title: string; status: string }[] {
      return query(
        (db, project, legacy) =>
          (db.prepare(`select path, title, status from docs where ${VISIBLE} order by path`).all(project, legacy) as {
            path: string;
            title: string;
            status: string;
          }[]).map((row) => ({ ...row })),
        [],
      );
    },
  };
}

export type VaultIndex = ReturnType<typeof openVaultIndex>;
