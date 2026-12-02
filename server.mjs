// ZombieCoder Skill MCP server — zero dependencies (Node >= 22.5, node:sqlite).
// Modes:
//   node server.mjs            stdio MCP (editors spawn this per session)
//   node server.mjs --http N   background HTTP server (/health, /search, /skill/<slug>, /list)
// Skills come from a SQLite DB (env ZOMBIE_SKILLS_DB, default ./skills.db).
// skill_search returns compact cards only; full bodies only via skill_get,
// so a large library never floods a client's context window.
// Every call is appended to zombie-skill-audit.jsonl (env ZOMBIE_SKILL_AUDIT).

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import http from "node:http";

const DB_PATH = process.env.ZOMBIE_SKILLS_DB || path.resolve(process.cwd(), "skills.db");
const AUDIT_PATH = process.env.ZOMBIE_SKILL_AUDIT || path.resolve(process.cwd(), "zombie-skill-audit.jsonl");
const BODY_CAP = 6000;

function audit(entry) {
  try { fs.appendFileSync(AUDIT_PATH, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n"); } catch {}
}

// --- load skills: discover the table by shape, prefer a term index if present ---
let skills = [], termIndex = null, dbOk = false;
try {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  for (const t of tables) {
    const c = db.prepare(`PRAGMA table_info(${JSON.stringify(t)})`).all().map(r => r.name);
    const pick = (...n) => n.find(x => c.includes(x)) || null;
    const slug = pick("slug", "id", "name"), name = pick("name", "title", "slug");
    const description = pick("description", "summary", "desc"), body = pick("body", "content", "instructions", "text");
    if (slug && name && body) {
      const tags = pick("tags", "keywords", "triggers"), id = pick("id");
      const sel = [slug, name, description, body, tags, id].filter(Boolean);
      skills = db.prepare(`SELECT ${sel.map(s => `"${s}"`).join(",")} FROM "${t}"`).all().map(r => ({
        id: id ? String(r[id] ?? "") : String(r[slug] ?? ""),
        slug: String(r[slug] ?? ""), name: String(r[name] ?? ""),
        description: description ? String(r[description] ?? "") : "",
        body: String(r[body] ?? ""), tags: tags ? String(r[tags] ?? "") : "",
      })).filter(s => s.slug);
      break;
    }
  }
  if (tables.includes("skill_terms")) {
    termIndex = new Map(); // term -> Map(skillId -> weight)
    for (const r of db.prepare("SELECT term, skill_id, weight FROM skill_terms").all()) {
      if (!termIndex.has(r.term)) termIndex.set(r.term, new Map());
      termIndex.get(r.term).set(String(r.skill_id), Number(r.weight) || 1);
    }
  }
  db.close();
  dbOk = skills.length > 0;
} catch (e) { audit({ event: "db_error", error: String(e && e.message || e) }); }

const byId = new Map(skills.map(s => [s.id, s]));
const STOP = new Set("the a an and or of to in for on with is are be this that it as at by from".split(" "));
const tokens = s => [...new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 1 && !STOP.has(t)))];

function search(query, limit = 5) {
  const q = tokens(query), scores = new Map();
  const add = (s, v) => scores.set(s.slug, (scores.get(s.slug) || 0) + v);
  if (termIndex) {
    for (const t of q) {
      const hits = termIndex.get(t);
      if (!hits) continue;
      const idf = 1 / Math.pow(hits.size, 0.4);
      for (const [sid, w] of hits) { const s = byId.get(sid); if (s) add(s, w * idf); }
    }
  } else {
    for (const s of skills) {
      const nameT = tokens(s.name), descT = tokens(s.description), tagT = tokens(s.tags), bodyT = new Set(tokens(s.body));
      for (const t of q) {
        if (nameT.includes(t)) add(s, 8);
        if (tagT.includes(t)) add(s, 5);
        if (descT.includes(t)) add(s, 3);
        if (bodyT.has(t)) add(s, 1);
      }
    }
  }
  const ql = query.toLowerCase();
  for (const s of skills) if (ql.includes(s.slug.replace(/-/g, " "))) add(s, 6);
  return [...scores.entries()].map(([slug, score]) => {
    const s = skills.find(x => x.slug === slug);
    return { slug, name: s.name, description: s.description, score: +score.toFixed(2) };
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(limit, 10)));
}

function getSkill(slug) {
  const s = skills.find(x => x.slug === slug);
  return s ? `# ${s.name}\n${s.description}\n\n${s.body.slice(0, BODY_CAP)}` : null;
}

// --- HTTP mode (background server) ---
const httpIdx = process.argv.indexOf("--http");
if (httpIdx >= 0) {
  const port = Number(process.argv[httpIdx + 1]) || 8788;
  http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (u.pathname === "/health") return json(200, { ok: dbOk, skills: skills.length, db: DB_PATH });
    if (u.pathname === "/search") {
      const q = u.searchParams.get("q") || "", hits = search(q, Number(u.searchParams.get("limit")) || 5);
      audit({ event: "http_search", query: q, returned: hits.map(h => h.slug) });
      return json(200, hits);
    }
    if (u.pathname.startsWith("/skill/")) {
      const slug = decodeURIComponent(u.pathname.slice(7)), body = getSkill(slug);
      audit({ event: "http_get", slug, found: !!body });
      return body ? json(200, { slug, body }) : json(404, { error: "not found" });
    }
    if (u.pathname === "/list") return json(200, skills.map(s => ({ slug: s.slug, description: s.description })));
    json(404, { error: "unknown path" });
  }).listen(port, "127.0.0.1", () => audit({ event: "http_start", port, skills: skills.length, dbOk }));
} else {
  // --- stdio MCP mode ---
  const TOOLS = [
    { name: "skill_search", description: "Search the ZombieCoder skill library by task keywords. Returns compact cards (slug, name, description, score) only — never full bodies. Call this first when a task matches a specialized procedure.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] } },
    { name: "skill_get", description: "Fetch one skill's full instructions by slug (from skill_search). Body is capped to protect the context window.",
      inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] } },
    { name: "skill_list", description: "List every skill slug with its description. Use sparingly; prefer skill_search.",
      inputSchema: { type: "object", properties: {} } },
  ];
  const send = o => process.stdout.write(JSON.stringify(o) + "\n");
  const result = (id, v) => send({ jsonrpc: "2.0", id, result: v });
  const error = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const textResult = (id, text) => result(id, { content: [{ type: "text", text }] });
  let clientInfo = null;
  readline.createInterface({ input: process.stdin }).on("line", line => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      clientInfo = params?.clientInfo || null;
      audit({ event: "initialize", client: clientInfo, db: DB_PATH, skills: skills.length, dbOk });
      result(id, { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "zombie-skill-mcp", version: "1.0.0" } });
    } else if (method === "ping") result(id, {});
    else if (method === "tools/list") result(id, { tools: TOOLS });
    else if (method === "tools/call") {
      const name = params?.name, args = params?.arguments || {};
      if (!dbOk) { textResult(id, `Skill database not available at ${DB_PATH}. Set ZOMBIE_SKILLS_DB.`); return; }
      if (name === "skill_search") {
        const hits = search(String(args.query || ""), Number(args.limit) || 5);
        audit({ event: "tools_call", client: clientInfo, tool: name, query: args.query, returned: hits.map(h => h.slug) });
        textResult(id, hits.length ? JSON.stringify(hits, null, 1) : "No matching skill. Proceed without one.");
      } else if (name === "skill_get") {
        const body = getSkill(args.slug);
        audit({ event: "tools_call", client: clientInfo, tool: name, slug: args.slug, found: !!body });
        textResult(id, body || `No skill with slug ${args.slug}`);
      } else if (name === "skill_list") {
        audit({ event: "tools_call", client: clientInfo, tool: name, returned: skills.length });
        textResult(id, skills.map(s => `${s.slug} — ${s.description}`).join("\n").slice(0, 12000));
      } else error(id, -32602, `Unknown tool: ${name}`);
    } else if (id !== undefined) error(id, -32601, `Method not found: ${method}`);
  });
  audit({ event: "server_start", mode: "stdio", db: DB_PATH, dbOk, skills: skills.length });
}
