import type { en } from './strings.ts';

export const ptBR: Partial<typeof en> = {
  memory: 'Memória',
  cognitionTitle: 'Reflexão em segundo plano',
  cognitionDesc: 'Permite que os Worlds peçam uma reflexão em segundo plano e recebam o resultado. Um pedido é atendido por vez e o primeiro plano continua funcionando. O custo e o uso contam na session “Reflexão em segundo plano”.',
  cognitionEnabled: 'Permitir que os Worlds peçam uma reflexão',
  cognitionEnabledDesc: 'Quando ativado, um World pode pedir ao bot que pense em algo (como uma planta do Minecraft) com o modelo principal, até 8 rodadas de ferramentas e 15 minutos no total. Quando desativado, os Worlds não veem esse recurso e usam a própria alternativa. Vale na hora.',
  dreamSession: 'Sonho (organização após a passagem)',
  cognitionSession: 'Reflexão em segundo plano (pedida por um World)',
};
