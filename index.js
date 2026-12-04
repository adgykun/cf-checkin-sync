var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var UPSTREAM_REPO = "chevy222/app-cf-checkin";
async function latestTag() {
  const r = await fetch(`https://github.com/${UPSTREAM_REPO}/releases/latest`, {
    headers: { "User-Agent": "cf-checkin-sync" },
    redirect: "manual"
  });
  const loc = r.headers.get("location") || "";
  const m = loc.match(/\/releases\/tag\/([^\/?#]+)/);
  if (m) return decodeURIComponent(m[1]);
  const r2 = await fetch(`https://github.com/${UPSTREAM_REPO}/releases/latest`, {
    headers: { "User-Agent": "cf-checkin-sync" }
  });
  const m2 = (r2.url || "").match(/\/releases\/tag\/([^\/?#]+)/);
  if (m2) return decodeURIComponent(m2[1]);
  throw new Error(`\u65E0\u6CD5\u53D6\u5F97\u6700\u65B0 tag\uFF08status ${r.status}\uFF09`);
}
__name(latestTag, "latestTag");
async function deployWorker(env, tag) {
  const url = `https://github.com/${UPSTREAM_REPO}/releases/download/${tag}/worker.js`;
  const r = await fetch(url, { headers: { "User-Agent": "cf-checkin-sync" } });
  if (!r.ok) throw new Error(`\u4E0B\u8F7D worker.js \u5931\u8D25 ${r.status}`);
  const code = await r.text();
  if (!code || code.length < 1e3) throw new Error("\u4E0B\u8F7D\u5185\u5BB9\u5F02\u5E38\uFF0C\u957F\u5EA6 " + (code || "").length);
  const metadata = {
    main_module: "worker.js",
    compatibility_date: env.COMPAT_DATE || "2026-09-30",
    bindings: [
      { type: "kv_namespace", name: "CHECKIN_KV", namespace_id: env.TARGET_KV_ID }
    ]
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
  const target = env.TARGET_WORKER || "checkin";
  const up = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT}/workers/scripts/${target}`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${env.CF_TOKEN}` },
      body: form
    }
  );
  const text = await up.text();
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
  }
  if (!up.ok || !j || j.success !== true) {
    throw new Error(`\u4E0A\u4F20\u5931\u8D25 HTTP ${up.status}: ${text.slice(0, 300)}`);
  }
  try {
    await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT}/workers/scripts/${target}/schedules`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${env.CF_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify([{ cron: "*/30 * * * *" }])
      }
    );
  } catch {
  }
  return { tag, bytes: code.length };
}
__name(deployWorker, "deployWorker");
async function runSync(env, force) {
  const tag = await latestTag();
  const last = await env.SYNC_KV.get("last_tag");
  if (!force && last === tag) {
    return { ok: true, skipped: true, tag, last };
  }
  const res = await deployWorker(env, tag);
  await env.SYNC_KV.put("last_tag", tag);
  return { ok: true, skipped: false, ...res, previous: last };
}
__name(runSync, "runSync");
var index_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const key = url.searchParams.get("key");
    const force = url.searchParams.get("force") === "1";
    if (!env.SYNC_KEY || key !== env.SYNC_KEY) {
      return new Response("unauthorized", { status: 401 });
    }
    if (url.pathname !== "/" && url.pathname !== "/sync") {
      return new Response("not found", { status: 404 });
    }
    try {
      const r = await runSync(env, force);
      return new Response(JSON.stringify(r, null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: String(e && e.message || e) }, null, 2), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runSync(env, false).then(
        (r) => console.log("sync ok", JSON.stringify(r)),
        (e) => console.error("sync fail", String(e && e.message || e))
      )
    );
  }
};
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
