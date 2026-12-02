# ZombieCoder Skill MCP — one-command install

Serves the ZombieCoder skill library (SQLite, 256 skills) to any MCP-capable
editor — Claude Code, Codex, Cursor, VS Code, OpenCode, Windsurf — without
flooding the context window. Zero npm dependencies; Node >= 22.5 only.

## One command

Linux / macOS:

```bash
git clone https://github.com/sahonsrabon40-design/skills.git zombie-skills
cd zombie-skills
sh run.sh /path/to/your/project
```

Windows (PowerShell):

```powershell
git clone https://github.com/sahonsrabon40-design/skills.git zombie-skills
cd zombie-skills
.\run.ps1 C:\path\to\your\project
```

That is the whole job. The installer then:

1. Clones the skill library repo once (for `skills.db`) into
   `<project>/.zombie-skills/` — skipped on later runs.
2. Detects installed editors (binary on PATH or known home folder).
3. Merges the `zombie-skills` MCP server into each detected editor's own
   config (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`,
   `~/.codex/config.toml`, `opencode.json`, Windsurf `mcp_config.json`).
   Existing entries are preserved; only our key is set.
4. Writes a small `zombie-skill-router/SKILL.md` pointer into each editor's
   skill folder, plus a marked block in `AGENTS.md` / `CLAUDE.md`.
5. Starts the background HTTP server (port 8788) and health-checks it.

## How it works

- `server.mjs` — stdio MCP server (editors spawn it per session) and, with
  `--http <port>`, a background HTTP server (`/health`, `/search?q=`,
  `/skill/<slug>`, `/list`).
- Tools: `skill_search` returns compact cards only (slug, name, description,
  score) using the library's own term index; `skill_get` returns one skill's
  body, capped at 6000 chars; `skill_list` lists everything. A 256-skill
  library therefore costs almost no context until a task actually matches.
- Audit: every call is appended to `.zombie-skills/zombie-skill-audit.jsonl`
  (client name, query, returned slugs). If an editor never calls
  `skill_search`, the log shows it — that is the reality check.

## Verify

```bash
curl http://127.0.0.1:8788/health
curl "http://127.0.0.1:8788/search?q=debug+playwright+test"
```

Then open your editor in the project, give it a specialized task, and read
the audit log.

## Honest limits

- MCP cannot force an agent to call a tool. The pointer SKILL.md + the
  AGENTS.md/CLAUDE.md block are the strongest nudge each editor's documented
  behavior allows. Whether a given editor actually calls `skill_search` is
  an empirical question — the audit log answers it per editor.
- The skills database is opened read-only. Audit data lives in a separate
  JSONL file, never inside the library DB.
- Requires Node >= 22.5 (built-in `node:sqlite`) and git for the first clone.

## Files

| File | Purpose |
| --- | --- |
| `server.mjs` | MCP (stdio) + HTTP server |
| `install.mjs` | One-command installer (clone, detect, configure, start) |
| `run.sh` / `run.ps1` | Thin wrappers for Linux/macOS and Windows |

MIT. Skill bodies remain the property of their original authors.
