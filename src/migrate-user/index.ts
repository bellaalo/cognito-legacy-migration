import { MigrationFailed, handleMigrateUser } from './handler';
import { consoleLogger, toLogLine } from './logging';
import { buildStore } from './store-factory';
import type { LegacyStore, MigrateUserTriggerEvent } from './types';

let storePromise: Promise<LegacyStore> | undefined;

/** Test hook. Production invocations reuse the store for the lifetime of the execution environment. */
export function resetStoreCacheForTests(): void {
  storePromise = undefined;
}

export async function handler(event: MigrateUserTriggerEvent): Promise<MigrateUserTriggerEvent> {
  const triggerSource = typeof event?.triggerSource === 'string' ? event.triggerSource : 'unknown';
  try {
    storePromise ??= buildStore();
    const store = await storePromise;
    return await handleMigrateUser(event, store, consoleLogger);
  } catch (error) {
    if (error instanceof MigrationFailed) {
      throw error;
    }
    storePromise = undefined;
    consoleLogger.log(
      toLogLine({
        component: 'migrate-user',
        triggerSource,
        outcome: 'dependency_failure',
        reason: 'unhandled',
        durationMs: 0,
      }),
    );
    throw new MigrationFailed();
  }
}
