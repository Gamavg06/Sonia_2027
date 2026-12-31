import { getStore } from "@netlify/blobs";

const STORE_NAME = "sonia-2027-wishes";
const STORE_KEY = "list";
const MAX_WISHES = 60;
const MAX_LENGTH = 90;

const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function getEnv(name) {
  try {
    if (typeof globalThis.Netlify !== "undefined" && globalThis.Netlify?.env?.get) {
      const val = globalThis.Netlify.env.get(name);
      if (val) return String(val).trim();
    }
  } catch (_) {}
  try {
    if (typeof process !== "undefined" && process?.env?.[name]) {
      return String(process.env[name]).trim();
    }
  } catch (_) {}
  return "";
}

function getTursoConfig() {
  const urlRaw = getEnv("TURSO_DATABASE_URL");
  const token = getEnv("TURSO_AUTH_TOKEN");
  if (!urlRaw || !token) return null;

  let httpUrl = urlRaw.replace(/^libsql:\/\//i, "https://");
  if (!/^https:\/\//i.test(httpUrl)) {
    httpUrl = "https://" + httpUrl;
  }
  httpUrl = httpUrl.replace(/\/+$/, "") + "/v2/pipeline";
  return { httpUrl, token };
}

function formatSqlArg(arg) {
  if (arg === null || arg === undefined) return { type: "null" };
  if (typeof arg === "number" && Number.isFinite(arg)) {
    return { type: "integer", value: String(Math.trunc(arg)) };
  }
  if (typeof arg === "boolean") {
    return { type: "integer", value: arg ? "1" : "0" };
  }
  return { type: "text", value: String(arg) };
}

async function tursoExecute(config, statements) {
  const requests = statements.map((stmt) => ({
    type: "execute",
    stmt: {
      sql: stmt.sql,
      args: (stmt.args || []).map(formatSqlArg)
    }
  }));
  requests.push({ type: "close" });

  const res = await fetch(config.httpUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ requests })
  });

  if (!res.ok) {
    throw new Error(`turso_http_${res.status}`);
  }

  const body = await res.json();
  const results = Array.isArray(body?.results) ? body.results : [];
  const parsed = [];

  for (let i = 0; i < statements.length; i++) {
    const entry = results[i];
    if (!entry || entry.type !== "ok") {
      throw new Error(entry?.error?.message || "turso_exec_error");
    }
    const result = entry.response?.result;
    if (!result || !Array.isArray(result.cols) || !result.cols.length) {
      parsed.push([]);
      continue;
    }
    const cols = result.cols.map((c) => c.name);
    const rows = (result.rows || []).map((row) => {
      const obj = {};
      row.forEach((cell, idx) => {
        obj[cols[idx]] = cell?.type === "null" ? null : cell?.value;
      });
      return obj;
    });
    parsed.push(rows);
  }
  return parsed;
}

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS deseos_sonia (
    id TEXT PRIMARY KEY,
    texto TEXT NOT NULL,
    texto_norm TEXT NOT NULL UNIQUE,
    creado_en TEXT NOT NULL
  )
`;

const SELECT_WISHES_SQL = `
  SELECT id, texto, creado_en
  FROM deseos_sonia
  ORDER BY creado_en ASC, id ASC
  LIMIT ${MAX_WISHES}
`;

const PRUNE_WISHES_SQL = `
  DELETE FROM deseos_sonia
  WHERE id NOT IN (
    SELECT id FROM deseos_sonia
    ORDER BY creado_en DESC, id DESC
    LIMIT ${MAX_WISHES}
  )
`;

function mapTursoRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => typeof r?.texto === "string" && r.texto.trim())
    .map((r) => ({
      id: String(r.id || ""),
      text: r.texto.trim().slice(0, MAX_LENGTH),
      createdAt: String(r.creado_en || new Date().toISOString())
    }));
}

function sanitizeList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const clean = [];
  for (const item of raw) {
    const text = (typeof item === "string" ? item : item?.text || "").trim().slice(0, MAX_LENGTH);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({
      id: typeof item?.id === "string" && item.id ? item.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      createdAt: typeof item?.createdAt === "string" && item.createdAt ? item.createdAt : new Date().toISOString()
    });
  }
  return clean.slice(-MAX_WISHES);
}

async function handleWithTurso(config, req, method) {
  if (method === "GET") {
    const [, rows] = await tursoExecute(config, [
      { sql: CREATE_TABLE_SQL },
      { sql: SELECT_WISHES_SQL }
    ]);
    return new Response(JSON.stringify({ ok: true, storage: "turso", wishes: mapTursoRows(rows) }), {
      status: 200,
      headers: jsonHeaders
    });
  }

  if (method === "POST") {
    const body = await req.json();
    const text = String(body?.text || "").trim().slice(0, MAX_LENGTH);
    if (!text) {
      return new Response(JSON.stringify({ ok: false, error: "empty_wish" }), {
        status: 400,
        headers: jsonHeaders
      });
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const norm = text.toLowerCase();
    const createdAt = new Date().toISOString();

    const [, , , rows] = await tursoExecute(config, [
      { sql: CREATE_TABLE_SQL },
      {
        sql: `INSERT OR IGNORE INTO deseos_sonia (id, texto, texto_norm, creado_en) VALUES (?, ?, ?, ?)`,
        args: [id, text, norm, createdAt]
      },
      { sql: PRUNE_WISHES_SQL },
      { sql: SELECT_WISHES_SQL }
    ]);

    return new Response(JSON.stringify({ ok: true, storage: "turso", wishes: mapTursoRows(rows) }), {
      status: 200,
      headers: jsonHeaders
    });
  }

  if (method === "DELETE") {
    const body = await req.json();
    const targetId = String(body?.id || "").trim();
    const targetText = String(body?.text || "").trim().toLowerCase();

    const statements = [{ sql: CREATE_TABLE_SQL }];
    if (targetId) {
      statements.push({ sql: `DELETE FROM deseos_sonia WHERE id = ?`, args: [targetId] });
    }
    if (targetText) {
      statements.push({ sql: `DELETE FROM deseos_sonia WHERE texto_norm = ?`, args: [targetText] });
    }
    statements.push({ sql: SELECT_WISHES_SQL });

    const results = await tursoExecute(config, statements);
    const rows = results[results.length - 1];

    return new Response(JSON.stringify({ ok: true, storage: "turso", wishes: mapTursoRows(rows) }), {
      status: 200,
      headers: jsonHeaders
    });
  }

  return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
    status: 405,
    headers: jsonHeaders
  });
}

async function handleWithBlobs(req, method) {
  let store;
  try {
    store = getStore(STORE_NAME);
  } catch (_) {
    return new Response(JSON.stringify({ ok: false, error: "store_unavailable" }), {
      status: 503,
      headers: jsonHeaders
    });
  }

  if (method === "GET") {
    try {
      const stored = await store.get(STORE_KEY, { type: "json" });
      const wishes = sanitizeList(stored);
      return new Response(JSON.stringify({ ok: true, storage: "blobs", wishes }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (_) {
      return new Response(JSON.stringify({ ok: false, error: "read_failed" }), {
        status: 500,
        headers: jsonHeaders
      });
    }
  }

  if (method === "POST") {
    try {
      const body = await req.json();
      const text = String(body?.text || "").trim().slice(0, MAX_LENGTH);
      if (!text) {
        return new Response(JSON.stringify({ ok: false, error: "empty_wish" }), {
          status: 400,
          headers: jsonHeaders
        });
      }

      const stored = await store.get(STORE_KEY, { type: "json" });
      const wishes = sanitizeList(stored);
      const exists = wishes.some((w) => w.text.toLowerCase() === text.toLowerCase());
      if (!exists) {
        wishes.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          text,
          createdAt: new Date().toISOString()
        });
      }
      const capped = wishes.slice(-MAX_WISHES);
      await store.setJSON(STORE_KEY, capped);

      return new Response(JSON.stringify({ ok: true, storage: "blobs", wishes: capped }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (_) {
      return new Response(JSON.stringify({ ok: false, error: "write_failed" }), {
        status: 500,
        headers: jsonHeaders
      });
    }
  }

  if (method === "DELETE") {
    try {
      const body = await req.json();
      const targetId = String(body?.id || "").trim();
      const targetText = String(body?.text || "").trim().toLowerCase();

      const stored = await store.get(STORE_KEY, { type: "json" });
      const wishes = sanitizeList(stored).filter((w) => {
        if (targetId && w.id === targetId) return false;
        if (targetText && w.text.toLowerCase() === targetText) return false;
        return true;
      });
      await store.setJSON(STORE_KEY, wishes);

      return new Response(JSON.stringify({ ok: true, storage: "blobs", wishes }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (_) {
      return new Response(JSON.stringify({ ok: false, error: "delete_failed" }), {
        status: 500,
        headers: jsonHeaders
      });
    }
  }

  return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
    status: 405,
    headers: jsonHeaders
  });
}

export default async (req) => {
  const method = (req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }

  if (!["GET", "POST", "DELETE"].includes(method)) {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: jsonHeaders
    });
  }

  const tursoConfig = getTursoConfig();
  if (tursoConfig) {
    try {
      return await handleWithTurso(tursoConfig, req, method);
    } catch (_) {
      return new Response(JSON.stringify({ ok: false, error: "turso_failed" }), {
        status: 500,
        headers: jsonHeaders
      });
    }
  }

  return handleWithBlobs(req, method);
};
