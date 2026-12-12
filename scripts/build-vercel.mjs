import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const outDir = path.join(root, "vercel_dist");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const folder of ["css", "js"]) {
  const src = path.join(root, "public", folder);
  const dest = path.join(outDir, folder);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dest, { recursive: true });
  }
}

console.log("Built static assets into vercel_dist/ (HTML pages served securely via /api/router).");
