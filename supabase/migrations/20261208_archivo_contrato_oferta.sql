-- ════════════════════════════════════════════════════════════════════════════
-- Contrato del constructor adjunto a su oferta
--
-- El constructor adjunta SU contrato al hacer la oferta (/builder/make-offer)
-- y el cliente lo ve en el expediente. Hasta ahora la oferta solo tenía
-- documentos sueltos (`archivo.tipo = 'documento'`): nada distinguía cuál de
-- ellos era el contrato.
--
-- 1. archivo.es_contrato marca ese documento. Sigue siendo tipo 'documento',
--    así que todas las listas que ya enseñan los documentos de la oferta lo
--    siguen mostrando; las que lo conocen lo destacan como contrato.
--    No se usa el valor 'contrato_pdf' del enum: es el del PDF que genera la
--    plataforma al adjudicar (bucket 'contratos'), otro documento distinto.
-- 2. Un contrato por oferta (índice único parcial) y solo en documentos de
--    oferta (check).
-- 3. RLS restrictivas, que se suman a las permisivas existentes:
--    · INSERT: solo el constructor dueño de la oferta (o un administrador)
--      puede marcar un archivo como contrato. La política `archivo_insert`
--      solo exige subido_por = auth.uid(): sin esta, cualquiera podría ocupar
--      el hueco del contrato de una oferta ajena.
--    · DELETE: el contrato solo se puede borrar mientras la oferta está
--      pendiente (el constructor lo reemplaza). Una vez aceptada o rechazada,
--      solo un administrador. El cliente debe poder seguir viéndolo.
--
-- La obligatoriedad (toda oferta nueva lleva contrato) la aplica el
-- formulario: la oferta se inserta antes que sus archivos, así que la base no
-- puede exigirlo en el INSERT de la oferta.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261208_archivo_contrato_oferta_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Marca de contrato ────────────────────────────────────────────────────

alter table public.archivo
  add column es_contrato boolean not null default false;

comment on column public.archivo.es_contrato is
  'Documento de oferta que es el contrato del constructor con el cliente. Uno por oferta.';

-- ── 2. Un contrato por oferta, solo en documentos de oferta ────────────────

alter table public.archivo
  add constraint archivo_contrato_solo_oferta
  check (not es_contrato or (oferta_id is not null and tipo = 'documento'));

create unique index archivo_un_contrato_por_oferta
  on public.archivo (oferta_id)
  where es_contrato;

-- ── 3. RLS restrictivas ─────────────────────────────────────────────────────

create policy archivo_contrato_insert_dueno_oferta
  on public.archivo
  as restrictive
  for insert
  to authenticated
  with check (
    not es_contrato
    or public.mi_rol() = 'administrador'
    or exists (
      select 1 from public.oferta o
       where o.id = archivo.oferta_id
         and o.constructor_id = auth.uid()
    )
  );

create policy archivo_contrato_delete_oferta_pendiente
  on public.archivo
  as restrictive
  for delete
  to authenticated
  using (
    not es_contrato
    or public.mi_rol() = 'administrador'
    or exists (
      select 1 from public.oferta o
       where o.id = archivo.oferta_id
         and o.estado = 'pendiente'
         and o.eliminada_en is null
    )
  );

-- ── 4. Comprobación ─────────────────────────────────────────────────────────

do $$
begin
  if exists (select 1 from public.archivo where es_contrato) then
    raise exception 'Ningún archivo debería quedar marcado como contrato al migrar';
  end if;
  if (select count(*) from pg_policies
       where schemaname = 'public' and tablename = 'archivo'
         and policyname in ('archivo_contrato_insert_dueno_oferta',
                            'archivo_contrato_delete_oferta_pendiente')
         and permissive = 'RESTRICTIVE') <> 2 then
    raise exception 'Faltan las políticas restrictivas del contrato';
  end if;
end;
$$;

commit;
