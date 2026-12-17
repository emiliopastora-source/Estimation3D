-- ════════════════════════════════════════════════════════════════════════════
-- Rollback de 20261216_archivo_verificacion.sql
--
-- Quita la tabla: se pierde qué contratos estaban verificados y todos vuelven a
-- salir como «Documentación por verificar». Los archivos no se tocan.
-- Desplegar antes el frontend anterior: el dashboard actual lee esta tabla y
-- sin ella muestra un error de carga.
-- ════════════════════════════════════════════════════════════════════════════

begin;

drop table if exists public.archivo_verificacion;

commit;

notify pgrst, 'reload schema';
