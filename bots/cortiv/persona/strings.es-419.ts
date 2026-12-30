import type { en } from './strings.ts';

export const es419: Partial<typeof en> = {
  memory: 'Memoria',
  cognitionTitle: 'Reflexión en segundo plano',
  cognitionDesc: 'Permite que los Worlds pidan una reflexión en segundo plano y reciban el resultado. Se atiende un pedido a la vez y el primer plano sigue funcionando. El costo y el uso cuentan en la session “Reflexión en segundo plano”.',
  cognitionEnabled: 'Permitir que los Worlds pidan una reflexión',
  cognitionEnabledDesc: 'Si está activado, un World puede pedirle al bot que piense algo (como un plano de Minecraft) con el modelo principal, hasta 8 rondas de herramientas y 15 minutos en total. Si está desactivado, los Worlds no ven esta función y usan su propia alternativa. Se aplica de inmediato.',
  dreamSession: 'Sueño (orden después del traspaso)',
  cognitionSession: 'Reflexión en segundo plano (pedida por un World)',
};
