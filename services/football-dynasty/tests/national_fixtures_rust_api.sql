DO $test$
DECLARE
  definition text;
  function_oid oid := 'public.fetch_national_fixtures(text)'::regprocedure;
BEGIN
  SELECT pg_get_functiondef(function_oid) INTO definition;

  IF position('/api/v1/collectors/espn/national-fixtures' IN definition) = 0 THEN
    RAISE EXCEPTION 'national fixture cron dispatcher does not target the shared Rust API';
  END IF;
  IF position('fixtures_invoke_key' IN definition) = 0
     OR position('net.http_post' IN definition) = 0
     OR position('jsonb_build_object(''mode'', p_mode)' IN definition) = 0 THEN
    RAISE EXCEPTION 'national fixture cron dispatcher lost its Vault bearer or mode contract';
  END IF;
  IF has_function_privilege('anon', function_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'national fixture cron dispatcher is exposed to browser roles';
  END IF;
  IF NOT has_function_privilege('service_role', function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'service role lost the existing national fixture dispatcher grant';
  END IF;
END;
$test$;
