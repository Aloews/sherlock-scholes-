do $test$
begin
  if public.verify_fixtures_invoke_key('ci-fixtures-invoke-key-0123456789-abcdefghijk') is not true then
    raise exception 'valid Vault token was rejected';
  end if;
  if public.verify_fixtures_invoke_key('ci-fixtures-invoke-key-xxxxxxxxxxxxxxxxxxxxxxxx') is not false then
    raise exception 'invalid Vault token was accepted';
  end if;
  if public.verify_fixtures_invoke_key(null) is not false then
    raise exception 'NULL Vault token was accepted';
  end if;
end;
$test$;

begin;
set local role fd_runtime;
select public.verify_fixtures_invoke_key('ci-fixtures-invoke-key-0123456789-abcdefghijk') as runtime_can_verify;
rollback;
