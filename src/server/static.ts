import { createReadStream, existsSync, statSync } from "node:fs";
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

export function serveStatic(root: string, pathname: string, res: ServerResponse): boolean {
  if (!existsSync(root)) return false;
  const decoded = decodeURIComponent(pathname);
  const relative = decoded.replace(/^\/+/, "");
  let target = path.resolve(root, relative);
  if (!target.startsWith(path.resolve(root))) return false;

  if (!existsSync(target) || statSync(target).isDirectory()) {
    const index = path.join(root, "index.html");
    if (!existsSync(index)) return false;
    target = index;
  }

  const stat = statSync(target);
  if (!stat.isFile()) return false;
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
