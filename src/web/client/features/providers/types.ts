import type { ProviderHubApi } from '../../../../providers/hub-api.ts';
export type { ListedModel } from '../../../../providers/base.ts';
export type HubState = ReturnType<ProviderHubApi['list']>;
export type Connection = HubState['providers'][number];
export type Detail = ReturnType<ProviderHubApi['detail']>;
export type Module = ReturnType<ProviderHubApi['moduleList']>[number];
export interface Editing {
  original: string | null;
  /** `keyAddress` is the source's address when its key is in the endpoint's file, which the copy takes over. */
  copyFrom?: { name: string; revision: string; keyAddress?: string };
  name: string;
  entry: Detail['entry'];
  revision?: string;
  /** The saved entry the edit started from: a save refused because the revision moved retries when the
   * saved entry is still this one (the key changed, not the fields), and asks otherwise. */
  base?: Detail['entry'];
  secretValue: string;
  /** The person chose to send the stored key to the address the form holds, which is on another origin. */
  moveSecret?: boolean;
  raw: Record<string, string>;
}
export const connectionPath = (name: string) => `/api/providers/${encodeURIComponent(name)}`;
