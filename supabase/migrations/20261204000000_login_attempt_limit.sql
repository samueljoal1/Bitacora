create table if not exists public.notebook_login_attempts (
  username text primary key check (username in ('SALO', 'SAMU')),
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  blocked_until timestamptz,
  updated_at timestamptz not null default now()
);

revoke all on public.notebook_login_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.notebook_login_attempts to service_role;

create or replace function public.check_login_attempt(
  p_username text,
  p_successful boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_attempt record;
begin
  if p_username not in ('SALO', 'SAMU') then
    return false;
  end if;

  select failed_attempts, blocked_until
  into current_attempt
  from public.notebook_login_attempts
  where username = p_username
  for update;

  if not found then
    insert into public.notebook_login_attempts (
      username,
      failed_attempts,
      blocked_until,
      updated_at
    ) values (
      p_username,
      case when p_successful then 0 else 1 end,
      null,
      now()
    );
    return p_successful;
  end if;

  if current_attempt.blocked_until is not null
     and current_attempt.blocked_until > now() then
    return false;
  end if;

  if p_successful then
    update public.notebook_login_attempts
    set failed_attempts = 0,
        blocked_until = null,
        updated_at = now()
    where username = p_username;
    return true;
  end if;

  if current_attempt.failed_attempts + 1 >= 5 then
    update public.notebook_login_attempts
    set failed_attempts = current_attempt.failed_attempts + 1,
        blocked_until = now() + interval '15 minutes',
        updated_at = now()
    where username = p_username;
  else
    update public.notebook_login_attempts
    set failed_attempts = current_attempt.failed_attempts + 1,
        blocked_until = null,
        updated_at = now()
    where username = p_username;
  end if;

  return false;
end;
$$;

revoke all on function public.check_login_attempt(text, boolean) from public, anon, authenticated;
grant execute on function public.check_login_attempt(text, boolean) to service_role;
