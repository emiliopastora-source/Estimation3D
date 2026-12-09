-- ════════════════════════════════════════════════════════════════════════════
-- Rollback de 20261208c_contrato_pdf_pendiente.sql
--
-- Devuelve las dos políticas del bucket 'contratos' a como estaban y quita el
-- disparador, su función y la tabla. Los PDF que siguieran pendientes en la
-- tabla quedan huérfanos en el bucket (solo un administrador puede borrarlos).
-- Desplegar antes el frontend anterior: el actual lee y borra en la tabla
-- (si no existe, lo registra en consola y sigue, sin romper el flujo).
-- ════════════════════════════════════════════════════════════════════════════

begin;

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
    )
  );

drop trigger if exists trg_contrato_pdf_pendiente on public.contrato;
drop function if exists public.fn_contrato_pdf_pendiente();
drop table if exists public.contrato_pdf_pendiente;

commit;
