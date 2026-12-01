import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const TOPICS = 8;
const LANGS = new Set(["ru", "en", "es", "pt", "fr", "ar", "ja", "ko", "zh"]);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "no_db" }, 503);

  try {
    let lang = "ru";
    let requestId = crypto.randomUUID();
    try {
      const body = await req.json();
      if (typeof body?.lang === "string") lang = body.lang;
      if (typeof body?.request_id === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(body.request_id)) {
        requestId = body.request_id;
      }
    } catch {
      // An omitted body defaults to Russian, matching the prior endpoint.
    }
    if (!LANGS.has(lang)) lang = "en";

    const db = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const keyRes = await db.rpc("digest_topics_key", {
      p_lang: lang,
      p_limit: TOPICS,
      p_hours: 24,
    });
    if (keyRes.error) return json({ error: "topics_key_failed" }, 500);
    const topicsKey = String(keyRes.data ?? "");
    if (!topicsKey) return json({ status: "no_topics" });

    const resultsRes = await db.rpc("digest_results", { p_hours: 48, p_limit: 6 });
    if (resultsRes.error) {
      console.error("[digest-summary] match results unavailable", resultsRes.error.message);
    }
    const results = (resultsRes.data ?? []) as Array<{
      sport_key: string; home_team: string; home_score: number; away_score: number; away_team: string;
    }>;
    const resultsKey = results.map((r) =>
      `${r.sport_key}:${r.home_team}${r.home_score}-${r.away_score}${r.away_team}`
    ).join("|");
    const cacheKey = `local-qwen25-3b-v1#${topicsKey}#${resultsKey}`;

    const cached = await db.from("digest_summary")
      .select("summary,model,generated_at,topics_key")
      .eq("lang", lang)
      .maybeSingle();
    if (cached.error) return json({ error: "summary_cache_unavailable" }, 503);
    if (cached.data && cached.data.topics_key === cacheKey) {
      return json({
        status: "ok",
        cached: true,
        summary: cached.data.summary,
        model: cached.data.model,
        generated_at: cached.data.generated_at,
      });
    }

    const topicsRes = await db.rpc("digest_topics", {
      p_lang: lang,
      p_limit: TOPICS,
      p_hours: 24,
    });
    if (topicsRes.error) return json({ error: "topics_failed" }, 500);
    const topics = topicsRes.data ?? [];
    if (!topics.length) return json({ status: "no_topics" });

    // The local worker (Ollama/Qwen) creates and caches this summary. The
    // Edge Function never calls a hosted model or accepts model output from
    // the browser.
    const dedupeKey = `digest-summary:${lang}:${cacheKey}`;
    const payload = { lang, cache_key: cacheKey, topics, results };
    const enqueue = async (key: string) => {
      const result = await db.rpc("enqueue_local_ai_job", {
        p_kind: "digest_summary",
        p_owner_telegram_id: null,
        p_dedupe_key: key,
        p_payload: payload,
      });
      return result;
    };

    // Everyone viewing the same language/source snapshot shares one local
    // inference job. A fresh request ID is used only to create a deliberate
    // retry after the shared job has reached a terminal failure.
    let queued = await enqueue(dedupeKey);
    if (queued.error || !queued.data) {
      console.error("[digest-summary] local queue failed", queued.error?.message ?? "missing job id");
      return json({ error: "local_ai_unavailable" }, 503);
    }
    let jobId = queued.data as string;
    let { data: jobState, error: stateError } = await db.from("local_ai_jobs")
      .select("status")
      .eq("id", jobId)
      .maybeSingle();
    if (stateError || !jobState) return json({ error: "local_ai_status_unavailable" }, 503);

    if (jobState.status === "failed") {
      queued = await enqueue(`${dedupeKey}:retry:${requestId}`);
      if (queued.error || !queued.data) {
        console.error("[digest-summary] local retry enqueue failed", queued.error?.message ?? "missing job id");
        return json({ error: "local_ai_unavailable" }, 503);
      }
      jobId = queued.data as string;
      const retryState = await db.from("local_ai_jobs")
        .select("status")
        .eq("id", jobId)
        .maybeSingle();
      if (retryState.error || !retryState.data) return json({ error: "local_ai_status_unavailable" }, 503);
      jobState = retryState.data;
    }
    if (jobState.status === "failed") return json({ status: "failed" }, 502);

    return json({
      status: "pending",
      job_id: jobId,
      model: "ollama/qwen2.5:3b",
    }, 202);
  } catch (error) {
    console.error("[digest-summary] failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "digest_summary_failed" }, 502);
  }
});
