import { getStore } from "@netlify/blobs";

const STORE_NAME = "sonia-2027-wishes";
const STORE_KEY = "list";
const MAX_WISHES = 60;
const MAX_LENGTH = 90;

const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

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

export default async (req) => {
  const method = (req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }

  let store;
  try {
    store = getStore(STORE_NAME);
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: "store_unavailable" }), {
      status: 503,
      headers: jsonHeaders
    });
  }

  if (method === "GET") {
    try {
      const stored = await store.get(STORE_KEY, { type: "json" });
      const wishes = sanitizeList(stored);
      return new Response(JSON.stringify({ ok: true, wishes }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (err) {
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

      return new Response(JSON.stringify({ ok: true, wishes: capped }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (err) {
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

      return new Response(JSON.stringify({ ok: true, wishes }), {
        status: 200,
        headers: jsonHeaders
      });
    } catch (err) {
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
};
