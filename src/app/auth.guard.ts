import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthSupabaseService } from './services/auth-supabase.service';
import { ROLES_ESTIMADOR, ROLES_CONSTRUCTOR, ROLES_ADMINISTRADOR } from './roles';
import { RolUsuario } from './types/supabase';

export const authGuard: CanActivateFn = async () => {
  const auth   = inject(AuthSupabaseService);
  const router = inject(Router);
  const user   = await auth.esperarUsuario();
  return user ? true : router.createUrlTree(['/login']);
};

/**
 * Deja pasar a los roles indicados; a los demás los manda a la ruta de inicio
 * del rol que se acaba de evaluar. No se vuelve a esperar el rol para
 * redirigir: si la primera espera no lo tenía (consulta lenta) y la segunda sí,
 * un administrador que abría una página suya acababa en su dashboard.
 */
function guardDeRol(roles: RolUsuario[]): CanActivateFn {
  return async () => {
    const auth   = inject(AuthSupabaseService);
    const router = inject(Router);
    const user   = await auth.esperarUsuario();
    if (!user) return router.createUrlTree(['/login']);
    const rol    = await auth.esperarRol();
    return rol && roles.includes(rol)
      ? true
      : router.createUrlTree([auth.rutaInicio(rol)]);
  };
}

export const estimatorGuard:   CanActivateFn = guardDeRol(ROLES_ESTIMADOR);
export const constructorGuard: CanActivateFn = guardDeRol(ROLES_CONSTRUCTOR);
export const adminGuard:       CanActivateFn = guardDeRol(ROLES_ADMINISTRADOR);

export const wildcardGuard: CanActivateFn = async () => {
  const auth   = inject(AuthSupabaseService);
  const router = inject(Router);
  const user   = await auth.esperarUsuario();
  if (!user) return router.createUrlTree(['/login']);
  try {
    return router.createUrlTree([await auth.getHomeRoute()]);
  } catch {
    return router.createUrlTree(['/login']);
  }
};

export const guestGuard: CanActivateFn = async () => {
  const auth   = inject(AuthSupabaseService);
  const router = inject(Router);
  const user   = await auth.esperarUsuario();
  if (!user) return true;
  try {
    return router.createUrlTree([await auth.getHomeRoute()]);
  } catch {
    return true;
  }
};
