/* ES module: API fetch wrapper with auth support. */

// Auth token: injected by backend into index.html when API_TOKEN is set (S-001).
const API_TOKEN = window.__API_TOKEN__ || "";

export async function api(path, options = {}) {
  const hdrs = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (API_TOKEN) hdrs["Authorization"] = "Bearer " + API_TOKEN;
  const { headers: _h, ...rest } = options;
  const res = await fetch(path, { headers: hdrs, ...rest });
  if (!res.ok) {
    const detail = await res.text();
    const err = new Error(detail || res.statusText);
    err.status = res.status; // HTTP-статус для особых случаев (напр. 404, UX §6.1.6)
    throw err;
  }
  return res.status === 204 ? null : res.json();
}
