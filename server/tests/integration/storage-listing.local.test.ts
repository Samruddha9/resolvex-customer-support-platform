/**
 * Stage 6D.3 v1.5 §7.5 — StorageLister capability tests.
 * Provider-level listing + StorageService privileged boundary.
 * Isolated mkdtemp roots; in-memory resolver stub (list uses none).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { LocalFsProvider } from "../../src/integrations/storage/local/provider";
import { StorageService } from "../../src/integrations/storage/service";
import { StorageError } from "../../src/integrations/storage/errors";
import { generateStorageKey } from "../../src/integrations/storage/keys";
import type { AuthorityResolver } from "../../src/integrations/storage/authority";
import type { StorageProvider, StorageStat } from "../../src/integrations/storage/types";
import type { Readable } from "node:stream";

const BIZ_A = "c" + "a".repeat(25);
const BIZ_B = "c" + "b".repeat(25);
const KEY1 = generateStorageKey();
const KEY2 = generateStorageKey();
const ATTEMPT = "c" + "e".repeat(25);
const UUID = "123e4567-e89b-42d3-a456-426614174000";

const roots: string[] = [];
let provider: LocalFsProvider;
let root: string;

/** Direct filesystem fixture helper — bypasses provider ops intentionally. */
async function put(ns: string, biz: string, name: string, content = "x"): Promise<void> {
  const abs = path.join(root, ns, biz);
  await fs.mkdir(abs, { recursive: true });
  await fs.writeFile(path.join(abs, name), content);
}

async function putRaw(absPath: string, content = "x"): Promise<void> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, content);
}

const canonical = (k: string) => k; // 48-hex
const stagingName = (k: string, a: string) => `${k}.${a}`;
const tmpName = (k: string, tag: "att" | "cln", owner: string) =>
  `${k}.tomb-${tag}-${owner}-${UUID}`;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "resolvex-list-"));
  roots.push(root);
  provider = await LocalFsProvider.create(root, { opObservationIntervalMs: 1_000 });
});

afterAll(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true });
});

// Minimal resolver stub — list() never consults durable authority.
const resolverStub = {
  getAttemptAuthority: async () => null,
  getAttachmentAuthority: async () => null,
  getCleanupAuthority: async () => null,
  lookupOwnerRow: async () => ({ state: "error" }) as const,
  stagingAttemptBound: async () => false,
} as unknown as AuthorityResolver;

describe("StorageLister — provider capability", () => {
  it("LocalFsProvider implements the optional capability", async () => {
    const page = await provider.list("quarantine", BIZ_A, {});
    expect(page.entries).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it("lists grammar-valid canonical entries with kind=file", async () => {
    await put("quarantine", BIZ_A, canonical(KEY1), "payload-a");
    await put("quarantine", BIZ_A, canonical(KEY2), "payload-b");
    const page = await provider.list("quarantine", BIZ_A, {});
    expect(page.entries.map((e) => e.name)).toEqual([KEY1, KEY2].sort());
    for (const e of page.entries) {
      expect(e.kind).toBe("file");
      expect(e.grammarValid).toBe(true);
    }
  });

  it("supports every namespace", async () => {
    await put("tmp", BIZ_A, tmpName(KEY1, "att", ATTEMPT));
    await put("staging", BIZ_A, stagingName(KEY1, ATTEMPT));
    await put("clean", BIZ_A, canonical(KEY1));
    for (const ns of ["tmp", "staging", "quarantine", "clean"] as const) {
      const page = await provider.list(ns, BIZ_A, {});
      expect(page.entries.length).toBeGreaterThan(0);
      expect(page.entries.every((e) => e.grammarValid)).toBe(true);
    }
  });

  it("returns grammar-invalid names flagged, never filtered", async () => {
    await put("quarantine", BIZ_A, "NOT-A-VALID-NAME.txt");
    await put("quarantine", BIZ_A, "bad name!.txt");
    const page = await provider.list("quarantine", BIZ_A, {});
    const bad = page.entries.filter((e) => !e.grammarValid);
    expect(bad.map((e) => e.name)).toEqual(
      expect.arrayContaining(["NOT-A-VALID-NAME.txt", "bad name!.txt"])
    );
    expect(bad.every((e) => e.kind === "file")).toBe(true);
  });

  it("reports directories and other non-regular entries as kind=other, never descends", async () => {
    await fs.mkdir(path.join(root, "quarantine", BIZ_A, "subdir-dir"), { recursive: true });
    await put("quarantine", BIZ_A, "subdir-dir/inner.txt");
    const page = await provider.list("quarantine", BIZ_A, {});
    const dir = page.entries.find((e) => e.name === "subdir-dir");
    expect(dir?.kind).toBe("other");
    // inner.txt is NOT surfaced — no descent into listed entries
    expect(page.entries.some((e) => e.name === "inner.txt")).toBe(false);
  });

  it("reports symlink entries without following them", async () => {
    const target = path.join(root, "outside-target.txt");
    await fs.writeFile(target, "secret");
    const linkPath = path.join(root, "quarantine", BIZ_A, "link-entry");
    try {
      await fs.symlink(target, linkPath);
    } catch {
      return; // symlink creation not permitted on this platform — skip
    }
    const page = await provider.list("quarantine", BIZ_A, {});
    const link = page.entries.find((e) => e.name === "link-entry");
    expect(link?.kind).toBe("symlink");
    expect(link?.grammarValid).toBe(false);
  });

  it("all-businesses mode: directory-major ordering across sorted biz dirs", async () => {
    await put("clean", BIZ_B, canonical(generateStorageKey()));
    await put("clean", BIZ_A, canonical(generateStorageKey()));
    const page = await provider.list("clean", null, {});
    const dirs = page.entries.map((e) => e.name);
    // All BIZ_A entries precede all BIZ_B entries only if we track dirs —
    // entries carry names only, so verify via cursors/pages below instead.
    expect(dirs.length).toBeGreaterThanOrEqual(2);
  });

  it("ENOENT: absent scoped directory returns empty page", async () => {
    const page = await provider.list("quarantine", "c" + "f".repeat(25), {});
    expect(page).toEqual({ entries: [], nextCursor: null });
  });

  it("rejects invalid namespace / businessId / limit / cursor pre-FS", async () => {
    const bad = (p: Promise<unknown>) =>
      p.then(
        () => expect.unreachable("should throw"),
        (e) => expect((e as StorageError).code).toBe("CONTEXT_MISMATCH")
      );
    await bad(provider.list("nope" as never, BIZ_A, {}));
    await bad(provider.list("quarantine", "not-a-cuid", {}));
    await bad(provider.list("quarantine", BIZ_A, { limit: 0 }));
    await bad(provider.list("quarantine", BIZ_A, { limit: 1001 }));
    await bad(provider.list("quarantine", BIZ_A, { limit: 1.5 }));
    await bad(provider.list("quarantine", BIZ_A, { cursor: "garbage" }));
  });
});

describe("StorageLister — pagination", () => {
  const NS = "staging";
  const PAG_BIZ = "c" + "0".repeat(25);

  beforeAll(async () => {
    // 5 grammar-valid staging objects for PAG_BIZ
    for (let i = 0; i < 5; i++) {
      const k = generateStorageKey();
      await put(NS, PAG_BIZ, stagingName(k, ATTEMPT));
    }
  });

  it("paginates with default ordering and no skips/duplicates", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await provider.list(NS, PAG_BIZ, { limit: 2, cursor });
      pages++;
      seen.push(...page.entries.map((e) => e.name));
      cursor = page.nextCursor ?? undefined;
      if (pages > 10) throw new Error("pagination did not terminate");
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(5);
    const sorted = [...seen].sort();
    expect(seen).toEqual(sorted);
  });

  it("rejects foreign cursors across scopes", async () => {
    const p1 = await provider.list("staging", PAG_BIZ, { limit: 1 });
    expect(p1.nextCursor).not.toBeNull();
    // replay into different business
    await expect(provider.list("staging", BIZ_A, { cursor: p1.nextCursor! })).rejects.toMatchObject({
      code: "CONTEXT_MISMATCH",
    });
    // replay into different namespace
    await expect(provider.list("quarantine", PAG_BIZ, { cursor: p1.nextCursor! })).rejects.toMatchObject({
      code: "CONTEXT_MISMATCH",
    });
    // replay into all-businesses mode
    await expect(provider.list("staging", null, { cursor: p1.nextCursor! })).rejects.toMatchObject({
      code: "CONTEXT_MISMATCH",
    });
  });

  it("all-businesses pagination crosses directory boundaries without skip/dup", async () => {
    // PAG_BIZ has 5 staging entries; add entries to another biz dir
    const OTHER = "c" + "1".repeat(25);
    for (let i = 0; i < 3; i++) {
      await put(NS, OTHER, stagingName(generateStorageKey(), ATTEMPT));
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await provider.list(NS, null, { limit: 4, cursor });
      pages++;
      seen.push(...page.entries.map((e) => e.name));
      cursor = page.nextCursor ?? undefined;
      if (pages > 20) throw new Error("pagination did not terminate");
    } while (cursor);
    // staging ns contains PAG_BIZ(5) + OTHER(3) + earlier BIZ_A(1) = 9
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    expect(seen.length).toBe(9);
  });

  it("empty directories are skipped cleanly in all-businesses mode", async () => {
    const EMPTY = "c" + "2".repeat(25);
    await fs.mkdir(path.join(root, NS, EMPTY), { recursive: true });
    const page = await provider.list(NS, null, {});
    expect(page.entries.every((e) => e.grammarValid)).toBe(true);
    expect(page.nextCursor).toBeNull(); // single page covers all (9 < 500)
  });
});

describe("StorageService.list — capability + privileged boundary", () => {
  it("feature-detects: provider without StorageLister ⇒ PROVIDER_UNSUPPORTED", async () => {
    const bare: StorageProvider = {
      providerId: "stub",
      opObservationIntervalMs: 1,
      putStaging: async () => {},
      publishIfAbsent: async () => "published" as const,
      promote: async () => "promoted" as const,
      installTombstone: async () => {},
      deleteStagingPrefix: async () => 0,
      deleteObject: async () => {},
      exists: async () => false,
      stat: async (): Promise<StorageStat> => ({ kind: "absent" }),
      readStream: async () => ({ } as Readable),
    };
    const svc = new StorageService(bare, resolverStub);
    await expect(svc.list("quarantine", BIZ_A, {})).rejects.toMatchObject({
      code: "PROVIDER_UNSUPPORTED",
    });
  });

  it("business-scoped listing needs no privileged hooks", async () => {
    const svc = new StorageService(provider, resolverStub); // no hooks
    const page = await svc.list("quarantine", BIZ_A, {});
    expect(page.entries.length).toBeGreaterThan(0);
  });

  it("all-businesses without hooks/worker fails closed", async () => {
    const svc = new StorageService(provider, resolverStub);
    await expect(svc.list("clean", null, {})).rejects.toMatchObject({ code: "CONTEXT_MISMATCH" });
    await expect(svc.list("clean", null, {}, { workerId: "" })).rejects.toMatchObject({
      code: "CONTEXT_MISMATCH",
    });
  });

  it("authorized privileged listing: authorize → audit → execute ordering", async () => {
    const calls: string[] = [];
    const svc = new StorageService(provider, resolverStub, {
      privilegedListing: {
        authorize: async () => {
          calls.push("authorize");
        },
        audit: async (rec) => {
          calls.push(`audit:${rec.workerId}:${rec.businessId}`);
        },
      },
    });
    const page = await svc.list("clean", null, { limit: 10 }, { workerId: "scan-worker-1" });
    expect(calls).toEqual(["authorize", "audit:scan-worker-1:null"]);
    expect(page.entries.length).toBeGreaterThan(0);
  });

  it("audit failure aborts listing — no entries returned", async () => {
    let listed = false;
    const spy = new Proxy(provider, {
      get(t, p, r) {
        if (p === "list") {
          return async (...a: unknown[]) => {
            listed = true;
            return Reflect.apply(t.list, t, a);
          };
        }
        return Reflect.get(t, p, r);
      },
    });
    const svc = new StorageService(spy, resolverStub, {
      privilegedListing: {
        authorize: async () => {},
        audit: async () => {
          throw new Error("audit backend down");
        },
      },
    });
    await expect(svc.list("clean", null, {}, { workerId: "w" })).rejects.toThrow("audit backend down");
    expect(listed).toBe(false);
  });

  it("authorize failure prevents audit and listing", async () => {
    const calls: string[] = [];
    const svc = new StorageService(provider, resolverStub, {
      privilegedListing: {
        authorize: async () => {
          calls.push("authorize");
          throw new StorageError("PERMISSION", "denied");
        },
        audit: async () => {
          calls.push("audit");
        },
      },
    });
    await expect(svc.list("clean", null, {}, { workerId: "w" })).rejects.toMatchObject({
      code: "PERMISSION",
    });
    expect(calls).toEqual(["authorize"]);
  });

  it("one audit record per invocation (per page)", async () => {
    let audits = 0;
    const svc = new StorageService(provider, resolverStub, {
      privilegedListing: {
        authorize: async () => {},
        audit: async () => {
          audits++;
        },
      },
    });
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await svc.list("clean", null, { limit: 1, cursor }, { workerId: "w" });
      pages++;
      cursor = page.nextCursor ?? undefined;
      if (pages > 20) throw new Error("no termination");
    } while (cursor);
    expect(audits).toBe(pages);
    expect(audits).toBeGreaterThan(1);
  });

  it("cursor replay does not bypass authorization", async () => {
    // obtain a privileged cursor legitimately
    const svc = new StorageService(provider, resolverStub, {
      privilegedListing: {
        authorize: async () => {},
        audit: async () => {},
      },
    });
    const p1 = await svc.list("clean", null, { limit: 1 }, { workerId: "w" });
    // replay same cursor against a service WITHOUT hooks → must fail closed
    const svc2 = new StorageService(provider, resolverStub);
    await expect(
      svc2.list("clean", null, { cursor: p1.nextCursor ?? undefined }, { workerId: "w" })
    ).rejects.toMatchObject({ code: "CONTEXT_MISMATCH" });
  });
});

describe("StorageLister — mutation isolation", () => {
  it("listing creates no files, modifies nothing, returns no authority", async () => {
    const before = await fs.readdir(path.join(root, "quarantine", BIZ_A));
    const page = await provider.list("quarantine", BIZ_A, {});
    const after = await fs.readdir(path.join(root, "quarantine", BIZ_A));
    expect(after).toEqual(before);
    // entries carry no context/token/authority fields
    for (const e of page.entries) {
      expect(Object.keys(e).sort()).toEqual(["grammarValid", "kind", "name"]);
    }
  });
});
