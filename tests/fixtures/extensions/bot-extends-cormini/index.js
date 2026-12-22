import base from 'cortico/bots/cormini/index.ts';
import { Cormini } from 'cortico/bots/cormini/persona/persona.ts';

export class Derived extends Cormini {}

export default { ...base, id: 'derived', basedOn: 'cormini', Cormini, build: (loaded, worlds) => {
  const parts = base.build(loaded, worlds);
  return { ...parts, persona: new Derived({ memoryDir: loaded.memoryDir, context: () => loaded.config.context, rounds: { ...loaded.config.rounds }, worlds, seedConstitution: 'x' }) };
} };
