import type { ClientReadCache } from "../../clientCache/clientReadCache";
import { bindLocalDataRuntime } from "../../localData/runtime";
import { createLocalSqliteFixture } from "../../localData/testing/sqliteFixture";

/** Business storage survives disposal/rebinding; disposable HTTP cache does not
 * stand in for committed feature records. */
export async function createHookLocalDataFixture(cache: ClientReadCache) {
  const sql = await createLocalSqliteFixture();
  let runtime = bindLocalDataRuntime(cache, async () => sql.storage);
  await runtime.context();
  return {
    storage: sql.storage,
    get runtime() {
      return runtime;
    },
    async rebind(next: ClientReadCache) {
      runtime.dispose();
      runtime = bindLocalDataRuntime(next, async () => sql.storage);
      await runtime.context();
    },
    dispose() {
      runtime.dispose();
      sql.close();
    },
  };
}
