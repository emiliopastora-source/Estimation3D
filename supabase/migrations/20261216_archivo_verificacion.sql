-- ════════════════════════════════════════════════════════════════════════════
-- Verificación del contrato del constructor
--
-- El dashboard de administración lista como «Documentación por verificar» los
-- contratos que el constructor adjunta a su oferta (archivo.es_contrato), pero
-- no había dónde apuntar que ya se revisaron: solo salían de la lista al
-- firmarse el contrato o al rechazarse la oferta.
--
-- archivo_verificacion guarda quién lo verificó y cuándo. Una fila = verificado.
--
-- Va en tabla aparte y no en columnas de `archivo` por permisos: el constructor
-- inserta sus propios archivos y el estimador puede editar cualquiera, así que
-- con columnas cualquiera de los dos podría darse por verificado. Aquí solo
-- escribe un administrador.
--
-- Reemplazar el contrato borra la fila de `archivo` e inserta otra: la
-- verificación se va en cascada y el contrato nuevo vuelve a estar por verificar.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261216_archivo_verificacion_rollback.sql
-- Aplicar ANTES de desplegar el frontend: el dashboard lee esta tabla.
-- ════════════════════════════════════════════════════════════════════════════

begin;

create table public.archivo_verificacion (
  archivo_id     uuid        primary key references public.archivo (id) on delete cascade,
  verificado_por uuid        default auth.uid() references public.perfil (id) on delete set null,
  verificado_en  timestamptz not null default now()
);

comment on table public.archivo_verificacion is
  'Contratos de constructor (archivo.es_contrato) que un administrador ya revisó. Una fila = verificado.';

alter table public.archivo_verificacion enable row level security;

create policy archivo_verificacion_select on public.archivo_verificacion
  for select to authenticated
  using (public.mi_rol() = 'administrador');

-- A nombre propio y solo sobre un contrato.
create policy archivo_verificacion_insert on public.archivo_verificacion
  for insert to authenticated
  with check (
    public.mi_rol() = 'administrador'
    and verificado_por = auth.uid()
    and exists (
      select 1 from public.archivo a
       where a.id = archivo_verificacion.archivo_id
         and a.es_contrato
    )
  );

-- Deshacer. No hay UPDATE: se quita y se vuelve a marcar.
create policy archivo_verificacion_delete on public.archivo_verificacion
  for delete to authenticated
  using (public.mi_rol() = 'administrador');

revoke all on public.archivo_verificacion from anon, authenticated;
grant select, delete on public.archivo_verificacion to authenticated;
-- La fecha la pone la base: el cliente no puede enviarla.
grant insert (archivo_id, verificado_por) on public.archivo_verificacion to authenticated;

-- ── Comprobaciones ──────────────────────────────────────────────────────────

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.archivo_verificacion'::regclass) then
    raise exception 'archivo_verificacion debe tener RLS activada';
  end if;
  if (select count(*) from pg_policies
       where schemaname = 'public' and tablename = 'archivo_verificacion') <> 3 then
    raise exception 'Faltan políticas en archivo_verificacion';
  end if;
  if has_table_privilege('anon', 'public.archivo_verificacion', 'select')
     or has_table_privilege('authenticated', 'public.archivo_verificacion', 'update') then
    raise exception 'archivo_verificacion tiene permisos de más';
  end if;
end;
$$;

commit;

notify pgrst, 'reload schema';
