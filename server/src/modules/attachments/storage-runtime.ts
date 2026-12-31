/**
 * Stage 6D.4 — storage runtime wiring.
 *
 * Lazily constructs the 6D.3 StorageService from env on first use.
 * STORAGE_LOCAL_ROOT empty/unset ⇒ construction fails ⇒ upload path
 * fails closed 503 (provider enablement remains an owner gate; dev/test
 * environments set the root explicitly).
 */

import { createStorageServiceFromEnv, StorageService } from "../../integrations/storage";
import { AppError } from "../../middleware/error-handler";

let servicePromise: Promise<StorageService> | null = null;

/**
 * Test hook — inject a prebuilt service (isolated mkdtemp roots) or a
 * promise (a rejected promise simulates construction-time unavailability
 * deterministically, independent of env configuration). `null` clears the
 * override so the next call rebuilds from env.
 */
export function setStorageServiceForTests(
  svc: StorageService | Promise<StorageService> | null
): void {
  servicePromise =
    svc == null ? null : svc instanceof Promise ? svc : Promise.resolve(svc);
}

export function getStorageService(): Promise<StorageService> {
  if (!servicePromise) {
    servicePromise = createStorageServiceFromEnv().catch(() => {
      servicePromise = null;
      throw new AppError(
        503,
        "ATTACHMENT_SUBSYSTEM_UNAVAILABLE",
        "Attachment storage is not configured."
      );
    });
  }
  return servicePromise;
}
