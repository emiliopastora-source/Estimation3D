-- ════════════════════════════════════════════════════════════════════════════
-- Rollback de 20261208_archivo_contrato_oferta.sql
--
-- Quita las dos políticas restrictivas, el índice, el check y la columna.
-- Los contratos ya subidos se conservan como documentos normales de su oferta
-- (tipo 'documento'): solo se pierde la marca que los distinguía.
-- Desplegar antes el frontend anterior: el actual lee y escribe es_contrato.
-- ════════════════════════════════════════════════════════════════════════════

begin;

drop policy if exists archivo_contrato_delete_oferta_pendiente on public.archivo;
drop policy if exists archivo_contrato_insert_dueno_oferta     on public.archivo;

drop index if exists public.archivo_un_contrato_por_oferta;

alter table public.archivo drop constraint if exists archivo_contrato_solo_oferta;
alter table public.archivo drop column if exists es_contrato;

commit;
