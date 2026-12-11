create schema if not exists vault;
create table if not exists vault.decrypted_secrets (
  name text primary key,
  decrypted_secret text not null
);
delete from vault.decrypted_secrets where name = 'fixtures_invoke_key';
insert into vault.decrypted_secrets(name,decrypted_secret)
values ('fixtures_invoke_key','ci-fixtures-invoke-key-0123456789-abcdefghijk');
