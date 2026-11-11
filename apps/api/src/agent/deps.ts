/**
 * Turn dependencies, built in one place.
 *
 * The web panel and the channel door must run the *same* turn: same provider
 * chain, same store, same services. Building them here keeps the two doors from
 * drifting apart — a fix to one is a fix to both.
 */
import { chainAgentProvider, defaultAgentProviders } from '@monarch/engine';
import type { Env } from '../db.js';
import { agentServices } from './tools.js';
import { liveStore } from './store.js';
import type { TurnDeps } from './service.js';

/** The provider chain for this deployment, or a stub that says it is unconfigured. */
function providerFor(env: Env) {
  const providers = defaultAgentProviders(env);
  if (!providers.length) {
    return {
      name: 'none',
      async chat() {
        return { text: 'المساعد غير مهيّأ (لا يوجد مفتاح نموذج).', toolCalls: [] };
      },
    };
  }
  return chainAgentProvider(providers, (name, error) => console.warn('agent:fallback', name, String(error)));
}

/** Everything a turn needs, scoped to one org. */
export function turnDeps(env: Env, orgId: string): TurnDeps {
  return { provider: providerFor(env), store: liveStore(env, orgId), services: agentServices(env, orgId) };
}
