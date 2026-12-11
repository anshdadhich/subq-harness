import { createReadStream, statSync } from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";
import type { ServerResponse } from "node:http";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const STAT_TTL_MS = 1000;
const statCache = new Map<string, { at: number; stat: Stats }>();

function statCached(target: string): Stats | undefined {
  const now = Date.now();
  const hit = statCache.get(target);
  if (hit && now - hit.at < STAT_TTL_MS) return hit.stat;
  try {
    const stat = statSync(target);
    statCache.set(target, { at: now, stat });
    return stat;
  } catch {
    statCache.delete(target);
    return undefined;
  }
}

export function serveStatic(root: string, pathname: string, res: ServerResponse): boolean {
  if (!statCached(root)?.isDirectory()) return false;
  const resolvedRoot = path.resolve(root);
  const decoded = decodeURIComponent(pathname);
  const relative = decoded.replace(/^\/+/, "");
  let target = path.resolve(resolvedRoot, relative);
  if (!target.startsWith(resolvedRoot)) return false;

  const direct = statCached(target);
  if (!direct || direct.isDirectory()) {
    const index = path.join(resolvedRoot, "index.html");
    if (!statCached(index)) return false;
    target = index;
  }

  const stat = statCached(target);
  if (!stat?.isFile()) return false;
  const ext = path.extname(target).toLowerCase();
  const immutable = target.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "content-length": stat.size,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  createReadStream(target).pipe(res);
  return true;
}
