// One-command installer (Windows + Linux, Node >= 22.5, zero dependencies).
//   node install.mjs [project-dir]
// Steps: clone the skills repo for skills.db -> detect editors -> merge MCP
// config into each detected editor -> write router SKILL.md pointers ->
// start the background HTTP server -> print a summary.
// Existing config entries are preserved; only the "zombie-skills" key is set.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(process.argv[2] || process.cwd());
const home = os.homedir();
const dataDir = process.env.ZOMBIE_SKILLS_HOME || path.join(project, ".zombie-skills");
const repoDir = path.join(dataDir, "repo");
const dbPath = path.join(repoDir, "skills.db");
const PORT = Number(process.env.ZOMBIE_SKILL_PORT) || 8788;
const SKILLS_REPO = "https://github.com/azurebluezone/zombiecoder-agent-skills.git";

const log = (...a) => console.log(...a);
function fail(msg) { console.error("ERROR:", msg); process.exit(1); }

// 0. Node version gate (node:sqlite needs >= 22.5)
const [maj, min] = process.versions.node.split(".").map(Number);
if (maj < 22 || (maj === 22 && min < 5)) fail(`Node >= 22.5 required (found ${process.versions.node}). Install a newer Node, then re-run.`);

// 1. Skills DB: clone once, reuse after
fs.mkdirSync(dataDir, { recursive: true });
if (!fs.existsSync(dbPath)) {
  log("cloning skills repo ->", repoDir);
  try { execFileSync("git", ["clone", "--depth", "1", SKILLS_REPO, repoDir], { stdio: "inherit" }); }
  catch { fail("git clone failed. Install git, check network, then re-run."); }
  if (!fs.existsSync(dbPath)) fail("skills.db not found after clone: " + dbPath);
} else log("skills.db present:", dbPath);

// 2. Editor detection (binary on PATH or known home dir)
const onPath = bin => {
  try { execFileSync(process.platform === "win32" ? "where" : "which", [bin], { stdio: "ignore" }); return true; }
  catch { return false; }
};
const editors = [
  { id: "claude",   label: "Claude Code", bin: "claude",   homeDir: path.join(home, ".claude"),          skillDir: ".claude/skills" },
  { id: "codex",    label: "Codex",       bin: "codex",    homeDir: path.join(home, ".codex"),           skillDir: ".agents/skills" },
  { id: "cursor",   label: "Cursor",      bin: "cursor",   homeDir: path.join(home, ".cursor"),          skillDir: ".cursor/skills" },
  { id: "vscode",   label: "VS Code",     bin: "code",     homeDir: path.join(home, ".vscode"),          skillDir: ".github/skills" },
  { id: "opencode", label: "OpenCode",    bin: "opencode", homeDir: path.join(home, ".config", "opencode"), skillDir: ".opencode/skills" },
  { id: "windsurf", label: "Windsurf",    bin: "windsurf", homeDir: path.join(home, ".codeium", "windsurf"), skillDir: ".devin/skills" },
].map(e => ({ ...e, detected: onPath(e.bin) || fs.existsSync(e.homeDir) }));
log("detected:", editors.filter(e => e.detected).map(e => e.label).join(", ") || "(none)");
log("not found:", editors.filter(e => !e.detected).map(e => e.label).join(", ") || "(none)");

const serverPath = path.join(here, "server.mjs");
const stdioCfg = { command: "node", args: [serverPath], env: { ZOMBIE_SKILLS_DB: dbPath } };

function mergeJson(file, mutate) {
  let obj = {};
  if (fs.existsSync(file)) { try { obj = JSON.parse(fs.readFileSync(file, "utf8")); } catch { fail("Cannot parse existing JSON: " + file); } }
  mutate(obj);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
  log("config updated:", file);
}

for (const e of editors.filter(x => x.detected)) {
  if (e.id === "claude") mergeJson(path.join(project, ".mcp.json"), o => { (o.mcpServers ??= {})["zombie-skills"] = stdioCfg; });
  if (e.id === "cursor") mergeJson(path.join(project, ".cursor", "mcp.json"), o => { (o.mcpServers ??= {})["zombie-skills"] = stdioCfg; });
  if (e.id === "vscode") mergeJson(path.join(project, ".vscode", "mcp.json"), o => { (o.servers ??= {})["zombie-skills"] = { type: "stdio", ...stdioCfg }; });
  if (e.id === "opencode") mergeJson(path.join(project, "opencode.json"), o => { (o.mcp ??= {})["zombie-skills"] = { type: "local", command: ["node", serverPath], environment: { ZOMBIE_SKILLS_DB: dbPath }, enabled: true }; });
  if (e.id === "windsurf") mergeJson(path.join(home, ".codeium", "windsurf", "mcp_config.json"), o => { (o.mcpServers ??= {})["zombie-skills"] = stdioCfg; });
  if (e.id === "codex") {
    const file = path.join(home, ".codex", "config.toml");
    const block = `# BEGIN zombie-skills\n[mcp_servers.zombie-skills]\ncommand = "node"\nargs = [${JSON.stringify(serverPath)}]\nenv = { ZOMBIE_SKILLS_DB = ${JSON.stringify(dbPath)} }\n# END zombie-skills`;
    let cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const re = /# BEGIN zombie-skills[\s\S]*?# END zombie-skills/;
    cur = re.test(cur) ? cur.replace(re, block) : (cur.trimEnd() + "\n\n" + block + "\n");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cur);
    log("config updated:", file);
  }
}

// 3. Router pointer SKILL.md + instruction blocks
const skillMd = `---
name: zombie-skill-router
description: Search the ZombieCoder skill library (SQLite via MCP) before starting any specialized task. Use when the task matches a known procedure such as debugging, testing, design, deployment, database work, or documentation.
---

# ZombieCoder skill router

A large skill library lives in a SQLite database behind the \`zombie-skills\`
MCP server. Do NOT try to load the whole library.

1. Before starting a specialized task, call the MCP tool \`skill_search\` with
   2-5 keywords from the task.
2. If a card matches, call \`skill_get\` with its slug and follow those instructions.
3. If nothing matches, proceed normally and say so.
4. Never paste more than one full skill body into context at a time.
`;
for (const e of editors.filter(x => x.detected)) {
  const dir = path.join(project, e.skillDir, "zombie-skill-router");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), skillMd);
  log("pointer:", path.join(e.skillDir, "zombie-skill-router", "SKILL.md"));
}
const block = `<!-- BEGIN zombie-skill-router -->
## ZombieCoder skills (MCP)
Before specialized tasks, call the \`skill_search\` MCP tool (server:
\`zombie-skills\`) with task keywords, then \`skill_get\` for the best match.
Do not load the whole library into context.
<!-- END zombie-skill-router -->`;
for (const f of ["AGENTS.md", "CLAUDE.md"]) {
  const p = path.join(project, f);
  let cur = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  const re = /<!-- BEGIN zombie-skill-router -->[\s\S]*?<!-- END zombie-skill-router -->/;
  fs.writeFileSync(p, re.test(cur) ? cur.replace(re, block) : (cur.trimEnd() + "\n\n" + block + "\n"));
  log("block updated:", f);
}

// 4. Background HTTP server (detached), PID + log in dataDir
const pidFile = path.join(dataDir, "server.pid");
let already = false;
if (fs.existsSync(pidFile)) {
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  try { process.kill(pid, 0); already = true; } catch {}
}
if (already) log("background server already running (pid file present)");
else {
  const out = fs.openSync(path.join(dataDir, "server.log"), "a");
  const child = spawn("node", [serverPath, "--http", String(PORT)], {
    detached: true, stdio: ["ignore", out, out],
    env: { ...process.env, ZOMBIE_SKILLS_DB: dbPath, ZOMBIE_SKILL_AUDIT: path.join(dataDir, "zombie-skill-audit.jsonl") },
  });
  child.unref();
  fs.writeFileSync(pidFile, String(child.pid));
  log("background server started, pid", child.pid, "port", PORT);
}

// 5. Health check
const wait = ms => new Promise(r => setTimeout(r, ms));
let health = null;
for (let i = 0; i < 10 && !health; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) health = await r.json(); } catch {}
  if (!health) await wait(500);
}
log(health ? `health OK: ${health.skills} skills loaded` : "health check FAILED — see server.log in " + dataDir);
log("audit log:", path.join(dataDir, "zombie-skill-audit.jsonl"));
log("DONE. Open your editor in this project and give it a specialized task; then read the audit log to see if it called skill_search.");
