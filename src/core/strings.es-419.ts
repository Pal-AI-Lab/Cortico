import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Agrupación de eventos, razonamiento y registros',
  description: '',
  language: {
    title: 'Idioma',
    description: 'Idioma predeterminado de la WebUI; los World también eligen con él el texto que lee el modelo. El idioma elegido en un navegador tiene prioridad allí.',
  },
  displayName: {
    title: 'Nombre visible',
    description: 'Se usa como título de la WebUI y como nombre del remitente en los mensajes del bot. La WebUI se actualiza de inmediato y un World en ejecución, al reiniciarse.',
  },
  quietGap: {
    title: 'Ventana de silencio',
    description: 'Entrega cuando pasa este tiempo desde el último evento. Al alcanzar el límite de tiempo o de tamaño, se adelanta.',
  },
  minBatchAge: {
    title: 'Tiempo mínimo de lote',
    description: 'Espera al menos este tiempo desde el primer evento. Los límites de tiempo y de tamaño tienen prioridad.',
  },
  maxBatchAge: {
    title: 'Tiempo máximo de lote',
    description: 'Espera como máximo este tiempo desde el primer evento.',
  },
  maxBatchSize: {
    title: 'Tamaño máximo del lote',
    suffix: 'elementos',
    description: 'Entrega en cuanto los eventos externos y los candidatos alcanzan esta cantidad. No cuentan los que generan su texto más tarde ni los que solo acompañan a un lote.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'Terminar la espera de reintento al cambiar de proveedor',
    description: 'Activado, al cambiar de proveedor, una solicitud que espera un reintento pasa de inmediato al nuevo. Una solicitud que está generando no se ve afectada.',
  },
  logFile: {
    title: 'Umbral del archivo de registro',
    description: 'Los registros por debajo de este nivel no se escriben en data/runs/<run>/log.jsonl.',
  },
  logStdout: {
    title: 'Umbral de impresión de registros',
    description: 'Los registros por debajo de este nivel no se imprimen en la salida estándar.',
  },
  logAreas: {
    title: 'Umbrales de archivo por área',
    description: '`área=nivel` separados por comas, por ejemplo `core.loop=trace,console=warn`. Se admite `.*`. Se aplica la coincidencia más larga. Las áreas sin coincidencia usan el umbral predeterminado.',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} debe ser un número`,
  below: (label: string, min: number) => `${label} no puede ser menor que ${min}`,
  above: (label: string, max: number) => `${label} no puede ser mayor que ${max}`,
  notInEnum: (label: string, options: string) => `${label} debe ser uno de: ${options}`,
  tooMany: (label: string, max: number) => `${label}: elige ${max} como máximo`,
  needsPair: (label: string) => `${label} requiere dos números`,
  first: (label: string) => `${label} (primer valor)`,
  second: (label: string) => `${label} (segundo valor)`,
  pairOrder: (label: string) => `${label}: el primer valor no puede superar al segundo`,
  empty: (label: string) => `${label} no puede estar vacío`,
  unknownKeys: (group: string, keys: string, declared: string) => `El grupo de configuración ${group} no declara ${keys}; claves que se pueden escribir: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (¿quisiste decir ${path}?)`,
};
