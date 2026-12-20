// `npm run dev:staging`: the local app against the staging database.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { stagingEnv } from "./staging-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
let env;
try {
  env = stagingEnv(readFileSync(join(root, ".env.staging.local"), "utf8"));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// Keep test temp files off the C: drive when a D: drive exists.
const tempRoot = "D:\\Temp\\huswell-testing";
if (process.platform === "win32" && existsSync("D:\\")) {
  mkdirSync(join(tempRoot, "tmp"), { recursive: true });
  env.TEMP = env.TMP = join(tempRoot, "tmp");
  env.PDF_BROWSER_PROFILE_DIR = join(tempRoot, "pdf");
}

console.log("Using the STAGING database. Open http://localhost:3100");
spawn(process.execPath, [join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", "3100"], {
  cwd: root,
  env: { ...process.env, ...env },
  stdio: "inherit",
}).on("exit", (code) => process.exit(code ?? 0));
