import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Agrupamento de eventos, raciocínio e logs',
  description: '',
  language: {
    title: 'Idioma',
    description: 'Idioma padrão da WebUI; os World também escolhem por ele o texto que o modelo lê. Um idioma escolhido em um navegador prevalece nele.',
  },
  displayName: {
    title: 'Nome de exibição',
    description: 'Usado no título da WebUI e como nome do remetente nas mensagens do bot. A WebUI atualiza na hora e um World em execução, depois de reiniciar.',
  },
  quietGap: {
    title: 'Janela de silêncio',
    description: 'Entrega quando passa este tempo desde o último evento. Ao atingir o limite de tempo ou de tamanho, a entrega é antecipada.',
  },
  minBatchAge: {
    title: 'Tempo mínimo de lote',
    description: 'Aguarda pelo menos este tempo desde o primeiro evento. Os limites de tempo e de tamanho têm prioridade.',
  },
  maxBatchAge: {
    title: 'Tempo máximo de lote',
    description: 'Aguarda no máximo este tempo desde o primeiro evento.',
  },
  maxBatchSize: {
    title: 'Tamanho máximo do lote',
    suffix: 'itens',
    description: 'Entrega assim que os eventos externos e os candidatos atingem esta quantidade. Não contam os que geram o texto depois nem os que só acompanham um lote.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'Encerrar a espera de nova tentativa ao trocar de provedor',
    description: 'Ativado, ao trocar de provedor, uma requisição que aguarda nova tentativa passa na hora para o novo. Uma requisição que está gerando não é afetada.',
  },
  logFile: {
    title: 'Limite do arquivo de log',
    description: 'Registros abaixo deste nível não são gravados em data/runs/<run>/log.jsonl.',
  },
  logStdout: {
    title: 'Limite de impressão de logs',
    description: 'Registros abaixo deste nível não são impressos na saída padrão.',
  },
  logAreas: {
    title: 'Limites de arquivo por área',
    description: '`área=nível` separados por vírgula, por exemplo `core.loop=trace,console=warn`. `.*` é aceito. Vale a correspondência mais longa. Áreas sem correspondência usam o limite padrão.',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} deve ser um número`,
  below: (label: string, min: number) => `${label} não pode ser menor que ${min}`,
  above: (label: string, max: number) => `${label} não pode ser maior que ${max}`,
  notInEnum: (label: string, options: string) => `${label} deve ser um destes: ${options}`,
  tooMany: (label: string, max: number) => `${label}: escolha no máximo ${max}`,
  needsPair: (label: string) => `${label} requer dois números`,
  first: (label: string) => `${label} (primeiro valor)`,
  second: (label: string) => `${label} (segundo valor)`,
  pairOrder: (label: string) => `${label}: o primeiro valor não pode exceder o segundo`,
  empty: (label: string) => `${label} não pode ficar vazio`,
  unknownKeys: (group: string, keys: string, declared: string) => `O grupo de configuração ${group} não declara ${keys}; chaves graváveis: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (você quis dizer ${path}?)`,
};
