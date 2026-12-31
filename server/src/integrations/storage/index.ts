/**
 * Stage 6D.3 — storage module factory (contract §19, §26).
 *
 * PROVIDER ENABLEMENT GATE: creating a provider here does NOT enable it.
 * Enablement requires §14 conformance evidence + separate owner
 * implementation authorization + owner-decided STORAGE_LOCAL_ROOT default
 * and reconciliation-window values. This factory exists so authorized
 * implementation/tests can construct providers against explicit roots.
 */

import { StorageError } from "./errors";
import { LocalFsProvider } from "./local/provider";
export type { StorageProvider } from "./types";
import { StorageService } from "./service";
import { PrismaAuthorityResolver } from "./authority";
import type { AuthorityResolver } from "./authority";

export * from "./types";
export * from "./errors";
export * from "./keys";
export * from "./tombstone";
export * from "./content-verify";
export * from "./service";
export * from "./authority";
export * from "./list-cursor";
export { LocalFsProvider } from "./local/provider";

/** §13.1/§13.5 — scheduling parameter defaults (owner config may override). */
export const DEFAULT_OP_OBSERVATION_INTERVAL_MS = 120_000;
export const DEFAULT_RECONCILE_WINDOW_MS = 900_000; // 600,000 lease + 300,000 margin

export interface StorageRuntimeConfig {
  provider: string;
  localRoot: string;
  opObservationIntervalMs: number;
  reconcileWindowMs: number;
  tombstoneSchemaVersion: number;
}

/**
 * Read the §19 config surface. STORAGE_LOCAL_ROOT has NO decided default
 * (owner gate) — an empty value is preserved as "" and MUST NOT be used
 * to bootstrap a provider until the owner decides.
 */
export function storageConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): StorageRuntimeConfig {
  return {
    provider: env.STORAGE_PROVIDER ?? "local",
    localRoot: env.STORAGE_LOCAL_ROOT ?? "",
    opObservationIntervalMs: Number(
      env.STORAGE_OP_OBSERVATION_INTERVAL_MS ?? DEFAULT_OP_OBSERVATION_INTERVAL_MS
    ),
    reconcileWindowMs: Number(
      env.STORAGE_RECONCILE_WINDOW_MS ?? DEFAULT_RECONCILE_WINDOW_MS
    ),
    tombstoneSchemaVersion: Number(env.STORAGE_TOMBSTONE_SCHEMA_VERSION ?? 1),
  };
}

/**
 * Construct a bootstrapped local provider. Caller MUST supply an explicit
 * root (tests: fs.mkdtemp dirs). Throws PROVIDER_UNSUPPORTED for non-local
 * provider ids and PERMISSION/INTERNAL for invalid roots.
 */
export async function createLocalProvider(
  root: string,
  opObservationIntervalMs: number = DEFAULT_OP_OBSERVATION_INTERVAL_MS
): Promise<LocalFsProvider> {
  if (!root) {
    throw new StorageError("PERMISSION", "storage root is not configured");
  }
  return LocalFsProvider.create(root, { opObservationIntervalMs });
}

/**
 * Convenience: provider + Prisma-backed service for production wiring.
 * NOT invoked by app bootstrap — 6D.3 delivers foundations only.
 */
export async function createStorageServiceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  resolver?: AuthorityResolver
): Promise<StorageService> {
  const cfg = storageConfigFromEnv(env);
  if (cfg.provider !== "local") {
    throw new StorageError("PROVIDER_UNSUPPORTED", `provider '${cfg.provider}' is not enabled`);
  }
  const provider = await createLocalProvider(cfg.localRoot, cfg.opObservationIntervalMs);
  return new StorageService(provider, resolver ?? new PrismaAuthorityResolver());
}
