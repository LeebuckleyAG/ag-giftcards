export const SCHEMA = `
create table if not exists users(
  id serial primary key,
  email text unique not null,
  name text not null,
  role text not null check (role in ('store','cs','admin')),
  store text,
  pass_hash text not null,
  pass_version int not null default 1,
  active boolean not null default true,
  must_change boolean not null default true,
  created_at timestamptz not null default now()
);

alter table users add column if not exists pending boolean not null default false;

create table if not exists login_attempts(
  id serial primary key,
  email text,
  ip text,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists la_email_at on login_attempts(email, at);
create index if not exists la_ip_at on login_attempts(ip, at);

create table if not exists cards(
  id serial primary key,
  code text unique not null,
  value_pence int not null check (value_pence > 0),
  sku text,
  status text not null default 'active' check (status in ('active','redeemed','void')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  issuance_key text unique,
  order_ref text,
  recipient_email text,
  note text,
  redeemed_at timestamptz,
  redeemed_by int references users(id),
  redeemed_store text,
  redeemed_channel text,
  redeemed_ref text,
  void_reason text,
  ct_synced boolean not null default false
);
create index if not exists cards_status on cards(status);
create index if not exists cards_order on cards(order_ref);

create table if not exists events(
  id serial primary key,
  card_id int references cards(id),
  type text not null,
  user_id int references users(id),
  store text,
  detail jsonb,
  at timestamptz not null default now()
);
create index if not exists ev_at on events(at desc);
create index if not exists ev_card on events(card_id);
create index if not exists ev_type_user_at on events(type, user_id, at);
`;
