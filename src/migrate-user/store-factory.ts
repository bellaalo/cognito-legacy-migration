import { StubLegacyStore } from './legacy-store';
import type { LegacyStore } from './types';

export async function buildStore(): Promise<LegacyStore> {
  const mode = process.env.LEGACY_STORE ?? 'stub';
  if (mode === 'stub') {
    return new StubLegacyStore();
  }
  if (mode === 'postgres') {
    const { createStoreFromEnvironment } = await import('./postgres-runtime');
    return createStoreFromEnvironment();
  }
  throw new Error('Unsupported LEGACY_STORE');
}
