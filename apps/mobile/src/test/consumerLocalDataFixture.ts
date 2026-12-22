import type { ClientReadCache } from "@noquitlingo/shared/client-cache";
import { createMobileLocalFixture } from "./localDataFixture";

/** Feature-consumer fixtures close and reopen the real SQLite connection, not
 * merely the QueryClient or the HTTP cache adapter. */
export async function createConsumerLocalDataFixture(cache: ClientReadCache) {
  const fixture = await createMobileLocalFixture(cache);
  fixture.runtime.setAvailable(true);
  return {
    get runtime() {
      return fixture.runtime;
    },
    get storage() {
      return fixture.storage;
    },
    async rebind(next: ClientReadCache) {
      await fixture.reopen(next);
      fixture.runtime.setAvailable(true);
    },
    dispose: fixture.dispose,
  };
}
