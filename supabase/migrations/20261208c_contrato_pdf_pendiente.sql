-- ════════════════════════════════════════════════════════════════════════════
-- PDF de contratos borrados: que se puedan quitar del bucket
--
-- Varias RPC borran contratos (adjudicar_ofertas, rechazar_oferta,
-- eliminar_oferta_admin) y el PDF de cada uno lo quita la app después, desde
-- el bucket 'contratos'. Pero las políticas del bucket solo dejan ver y borrar
-- un PDF al cliente de un contrato QUE EXISTE: cuando la app llega, la fila ya
-- no está, Storage no ve el objeto y no borra nada (sin error). Así quedaron
-- 22 PDF huérfanos, limpiados a mano el 2026-12-08.
--
-- 1. contrato_pdf_pendiente: al borrarse un contrato con PDF, un disparador
--    apunta su ruta y de quién era (cliente y expediente). Es también la cola
--    de lo que falta por quitar del bucket: la app borra el objeto y luego la
--    fila; si algo falla, la fila sigue ahí y se reintenta la próxima vez.
-- 2. Las políticas de lectura y borrado del bucket aceptan además al cliente
--    del contrato borrado, solo para ese PDF. Storage necesita las dos: borra
--    con un DELETE ... WHERE name = ..., que exige poder leer la fila.
--
-- No sirve «cualquiera puede borrar un PDF sin contrato»: el cliente no ve
-- los contratos ajenos (RLS), así que para él todos los PDF ajenos parecerían
-- huérfanos, y además tendría que poder leerlos.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261208c_contrato_pdf_pendiente_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Rutas pendientes de borrar ───────────────────────────────────────────

create table public.contrato_pdf_pendiente (
  url_pdf       text        primary key,
  contrato_id   uuid        not null,
  expediente_id uuid        not null,
  cliente_id    uuid        not null,
  borrado_en    timestamptz not null default now()
);

comment on table public.contrato_pdf_pendiente is
  'PDF (bucket contratos) de contratos ya borrados que faltan por quitar del bucket. '
  'Lo llena trg_contrato_pdf_pendiente; la app borra el objeto y después la fila.';

create index contrato_pdf_pendiente_expediente_idx
  on public.contrato_pdf_pendiente (expediente_id);

alter table public.contrato_pdf_pendiente enable row level security;

-- Sin políticas de INSERT ni UPDATE: solo escribe el disparador.
create policy contrato_pdf_pendiente_select on public.contrato_pdf_pendiente
  for select to authenticated
  using (public.mi_rol() = 'administrador' or cliente_id = auth.uid());

create policy contrato_pdf_pendiente_delete on public.contrato_pdf_pendiente
  for delete to authenticated
  using (public.mi_rol() = 'administrador' or cliente_id = auth.uid());

revoke all on public.contrato_pdf_pendiente from anon, authenticated;
grant select, delete on public.contrato_pdf_pendiente to authenticated;

-- SECURITY DEFINER: el contrato puede borrarlo un usuario que no tiene permiso
-- de escritura en la tabla.
create function public.fn_contrato_pdf_pendiente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.contrato_pdf_pendiente (url_pdf, contrato_id, expediente_id, cliente_id)
  values (old.url_pdf, old.id, old.expediente_id, old.cliente_id)
  on conflict (url_pdf) do nothing;
  return old;
end;
$$;

create trigger trg_contrato_pdf_pendiente
  after delete on public.contrato
  for each row
  when (old.url_pdf is not null)
  execute function public.fn_contrato_pdf_pendiente();

-- ── 2. Bucket: el cliente del contrato borrado puede ver y borrar su PDF ────

alter policy "contratos storage: lectura por rol" on storage.objects
  using (
    bucket_id = 'contratos'
    and (
      public.mi_rol() = 'administrador'
      or exists (
        select 1 from public.contrato c
        where split_part(objects.name, '.', 1) = c.id::text
          and (c.cliente_id = auth.uid() or c.constructor_id = auth.uid())
      )
      or exists (
        select 1 from public.contrato_pdf_pendiente p
        where p.url_pdf = objects.name
          and p.cliente_id = auth.uid()
      )
    )
  );

alter policy "contratos storage: cliente elimina su pdf" on storage.objects
  using (
    bucket_id = 'contratos'
    and (
      public.mi_rol() = 'administrador'
      or exists (
        select 1 from public.contrato c
        where split_part(objects.name, '.', 1) = c.id::text
          and c.cliente_id = auth.uid()
      )
      or exists (
        select 1 from public.contrato_pdf_pendiente p
        where p.url_pdf = objects.name
          and p.cliente_id = auth.uid()
      )
    )
  );

-- ── Comprobaciones ──────────────────────────────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_trigger
                 where tgname = 'trg_contrato_pdf_pendiente'
                   and tgrelid = 'public.contrato'::regclass) then
    raise exception 'Falta el disparador trg_contrato_pdf_pendiente';
  end if;
  if (select count(*) from pg_policies
       where schemaname = 'storage' and tablename = 'objects'
         and policyname in ('contratos storage: lectura por rol',
                            'contratos storage: cliente elimina su pdf')
         and qual like '%contrato_pdf_pendiente%') <> 2 then
    raise exception 'Las políticas del bucket contratos no incluyen el PDF pendiente';
  end if;
end;
$$;

commit;
