-- Local clip-title enrichment must not depend on the paid-model kill switch.
-- The legacy goal_clips_needing_title() intentionally obeys llm_auto_enabled();
-- this queue is served by local Ollama and therefore uses a separate RPC.
create or replace function public.local_ai_goal_clips_needing_title(p_limit integer default 20)
returns table(video_id text, title text, channel text)
language sql
stable
security definer
set search_path = public
as $$
  select g.video_id, g.title, g.channel
  from public.goal_clips g
  where g.title_generated is null
    and nullif(btrim(g.title), '') is not null
  order by g.published_at desc
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;

revoke all on function public.local_ai_goal_clips_needing_title(integer) from public, anon, authenticated;
grant execute on function public.local_ai_goal_clips_needing_title(integer) to service_role;

comment on function public.local_ai_goal_clips_needing_title(integer) is
  'Candidates for local Ollama clip-title enrichment; deliberately independent of the paid LLM auto-switch.';
