import { describe, it, expect } from "vitest";
import {
  CUID_RE,
  STORAGE_KEY_RE,
  UUID_RE,
  generateStorageKey,
  stagingObjectPath,
  stagingPartTempPath,
  quarantinePath,
  cleanPath,
  tombstoneTempPath,
  parseStoragePath,
  parseStagingName,
  parseTmpTombstoneName,
  isR8BoundaryName,
  parseR8BoundaryPrefix,
  assertTransition,
  assertCtxPathBinding,
  ownerKindToTag,
  tagToOwnerKind,
} from "../../src/integrations/storage/keys";
import { StorageError } from "../../src/integrations/storage/errors";
import type {
  AttemptContext,
  ClaimContext,
  ScanContext,
  TerminalSweepContext,
} from "../../src/integrations/storage/types";

const BIZ = "c" + "a".repeat(25); // valid cuid shape
const KEY = "ab".repeat(24); // 48 hex
const ATTEMPT = "c" + "b".repeat(25);
const ATTACH = "c" + "c".repeat(25);
const RECORD = "c" + "d".repeat(25);
const UUID = "123e4567-e89b-42d3-a456-426614174000";

const attemptCtx: AttemptContext = {
  authority: "upload-attempt",
  businessId: BIZ,
  storageKey: KEY,
  fencingToken: "tok",
  attemptId: ATTEMPT,
};
const scanCtx: ScanContext = {
  authority: "scan-lease",
  businessId: BIZ,
  storageKey: KEY,
  fencingToken: "stok",
  attachmentId: ATTACH,
};
const claimCtx: ClaimContext = {
  authority: "cleanup-claim",
  businessId: BIZ,
  storageKey: KEY,
  fencingToken: "ctok",
  cleanupRecordId: RECORD,
};
const termCtx: TerminalSweepContext = {
  authority: "terminal-owner",
  businessId: BIZ,
  storageKey: KEY,
  ownerKind: "attachment",
  ownerId: ATTACH,
};

describe("storage keys (§9)", () => {
  it("generates 48 lowercase hex chars", () => {
    for (let i = 0; i < 20; i++) {
      const k = generateStorageKey();
      expect(k).toMatch(STORAGE_KEY_RE);
      expect(k).toHaveLength(48);
    }
  });
});

describe("path grammar (§8.1)", () => {
  it("parses valid paths in all four namespaces", () => {
    expect(parseStoragePath(`staging/${BIZ}/${KEY}.${ATTEMPT}`).namespace).toBe("staging");
    expect(parseStoragePath(`quarantine/${BIZ}/${KEY}`).namespace).toBe("quarantine");
    expect(parseStoragePath(`clean/${BIZ}/${KEY}`).namespace).toBe("clean");
    expect(
      parseStoragePath(`tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}-${UUID}`).namespace
    ).toBe("tmp");
  });

  it("rejects traversal, separators, colon, absolute, wrong depth (ST-13/33)", () => {
    const bad = [
      `staging/${BIZ}/../${KEY}`,
      `staging/${BIZ}/${KEY}.${ATTEMPT}/../../etc`,
      `staging\\${BIZ}\\${KEY}.${ATTEMPT}`,
      `staging/${BIZ}/${KEY}.${ATTEMPT}%2e`,
      `staging/${BIZ}/${KEY}.${ATTEMPT}:ads`,
      `/staging/${BIZ}/${KEY}`,
      `C:/staging/${BIZ}/${KEY}`,
      `staging/${BIZ}`,
      `staging/${BIZ}/${KEY}.${ATTEMPT}/extra`,
      `other/${BIZ}/${KEY}`,
      `staging/not-a-cuid/${KEY}`,
      `staging/${BIZ}/${KEY.toUpperCase()}.${ATTEMPT}`, // uppercase hex key
      `staging/${BIZ}/${KEY}.notacuid`,
    ];
    for (const p of bad) {
      expect(() => parseStoragePath(p), p).toThrow(StorageError);
    }
  });

  it("builders produce grammar-conformant paths", () => {
    expect(stagingObjectPath(BIZ, KEY, ATTEMPT)).toBe(`staging/${BIZ}/${KEY}.${ATTEMPT}`);
    const part = stagingPartTempPath(BIZ, KEY, ATTEMPT);
    expect(part).toMatch(new RegExp(`^staging/${BIZ}/${KEY}\\.${ATTEMPT}\\.part-${UUID_RE.source.slice(1, -1)}$`));
    expect(parseStagingName(`${KEY}.${ATTEMPT}.part-${UUID}`)?.partUuid).toBe(UUID);
    const tmp = tombstoneTempPath(BIZ, KEY, "att", ATTACH);
    const parsed = parseTmpTombstoneName(tmp.split("/")[2]!);
    expect(parsed).toMatchObject({ storageKey: KEY, tag: "att", ownerId: ATTACH });
    expect(parsed!.uuid).toMatch(UUID_RE);
  });
});

describe("§8.0 tmp tombstone grammar + ownerKind↔tag", () => {
  it("maps ownerKind to tag both directions", () => {
    expect(ownerKindToTag("attachment")).toBe("att");
    expect(ownerKindToTag("cleanup")).toBe("cln");
    expect(tagToOwnerKind("att")).toBe("attachment");
    expect(tagToOwnerKind("cln")).toBe("cleanup");
  });

  it("rejects non-§8.0 tmp names", () => {
    for (const name of [
      `${KEY}.tomb-xx-${ATTACH}-${UUID}`,
      `${KEY}.tomb-att-${ATTACH}`, // missing uuid
      `${KEY}.tmp-${ATTACH}-${UUID}`,
      `xyz.tomb-att-${ATTACH}-${UUID}`,
      `${KEY}.tomb-att-${ATTEMPT}-${UUID}`, // attemptId is cuid-shaped but wrong owner kind is fine — still parses; binding catches it
    ]) {
      // parse-level: only grammar checked here; owner binding is ctx-level.
      const p = parseTmpTombstoneName(name);
      if (name === `${KEY}.tomb-att-${ATTEMPT}-${UUID}`) {
        expect(p).not.toBeNull(); // grammar-valid; ctx binding rejects later
      } else {
        expect(p, name).toBeNull();
      }
    }
  });
});

describe("§8.1.2 R8 boundary (ST-28 names)", () => {
  it("accepts exactly the two permitted forms", () => {
    expect(isR8BoundaryName(`${KEY}.${ATTEMPT}`, KEY, ATTEMPT)).toBe(true);
    expect(isR8BoundaryName(`${KEY}.${ATTEMPT}.part-${UUID}`, KEY, ATTEMPT)).toBe(true);
  });

  it("rejects every crafted name", () => {
    const otherAttempt = "c" + "e".repeat(25);
    const crafted = [
      `${KEY}.${otherAttempt}`, // other attemptId
      `${KEY}.x`,
      `${KEY}`,
      `${KEY}.${ATTEMPT}.evil`,
      `${KEY}.${ATTEMPT}.part-notauuid`,
      `${KEY}.${ATTEMPT}.part-${UUID}.extra`,
      `ff${KEY.slice(2)}.${ATTEMPT}`, // different key
      `${KEY}.tomb-att-${ATTACH}-${UUID}`, // T1 tmp name in staging ns
      `${KEY}.${ATTEMPT}.PART-${UUID}`, // case
    ];
    for (const n of crafted) {
      expect(isR8BoundaryName(n, KEY, ATTEMPT), n).toBe(false);
    }
  });

  it("parseR8BoundaryPrefix enforces boundary root", () => {
    expect(parseR8BoundaryPrefix(`staging/${BIZ}/${KEY}.${ATTEMPT}`)).toEqual({
      businessId: BIZ,
      storageKey: KEY,
      attemptId: ATTEMPT,
    });
    expect(() => parseR8BoundaryPrefix(`staging/${BIZ}/${KEY}.${ATTEMPT}.part-${UUID}`)).toThrow(
      StorageError
    );
    expect(() => parseR8BoundaryPrefix(`quarantine/${BIZ}/${KEY}`)).toThrow(StorageError);
    expect(() => parseR8BoundaryPrefix(`staging/${BIZ}/${KEY}`)).toThrow(StorageError);
  });
});

describe("§10.4 D64 transitions", () => {
  it("allows staging→quarantine and quarantine→clean", () => {
    expect(() =>
      assertTransition(
        "publishIfAbsent",
        `staging/${BIZ}/${KEY}.${ATTEMPT}`,
        `quarantine/${BIZ}/${KEY}`
      )
    ).not.toThrow();
    expect(() =>
      assertTransition("promote", `quarantine/${BIZ}/${KEY}`, `clean/${BIZ}/${KEY}`)
    ).not.toThrow();
    expect(() =>
      assertTransition("installTombstone", null, `quarantine/${BIZ}/${KEY}`)
    ).not.toThrow();
    expect(() =>
      assertTransition("installTombstone", null, `clean/${BIZ}/${KEY}`)
    ).not.toThrow();
  });

  it("rejects prohibited transitions (ST-32)", () => {
    const bad: [Parameters<typeof assertTransition>[0], string | null, string][] = [
      ["publishIfAbsent", `clean/${BIZ}/${KEY}`, `quarantine/${BIZ}/${KEY}`],
      ["publishIfAbsent", `staging/${BIZ}/${KEY}.${ATTEMPT}`, `clean/${BIZ}/${KEY}`],
      ["promote", `staging/${BIZ}/${KEY}.${ATTEMPT}`, `clean/${BIZ}/${KEY}`],
      ["promote", `quarantine/${BIZ}/${KEY}`, `quarantine/${BIZ}/${KEY}`],
      ["promote", `clean/${BIZ}/${KEY}`, `quarantine/${BIZ}/${KEY}`],
      ["installTombstone", null, `staging/${BIZ}/${KEY}.${ATTEMPT}`],
      ["installTombstone", null, `tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}-${UUID}`],
    ];
    for (const [op, src, dst] of bad) {
      expect(() => assertTransition(op, src, dst), `${op} ${src}→${dst}`).toThrow(StorageError);
    }
  });
});

describe("§7.2 ctx↔path binding (ST-40 negatives)", () => {
  it("putStaging requires AttemptContext + attempt-bound staging path", () => {
    expect(() =>
      assertCtxPathBinding("putStaging", attemptCtx, `staging/${BIZ}/${KEY}.${ATTEMPT}`)
    ).not.toThrow();
    expect(() =>
      assertCtxPathBinding("putStaging", scanCtx as never, `staging/${BIZ}/${KEY}.${ATTEMPT}`)
    ).toThrow(StorageError);
    expect(() =>
      assertCtxPathBinding(
        "putStaging",
        attemptCtx,
        `staging/${BIZ}/${KEY}.c${"f".repeat(25)}`
      )
    ).toThrow(StorageError); // different attemptId
    expect(() =>
      assertCtxPathBinding("putStaging", attemptCtx, `quarantine/${BIZ}/${KEY}`)
    ).toThrow(StorageError);
  });

  it("deleteStagingPrefix rejects TerminalSweepContext and non-boundary", () => {
    const prefix = `staging/${BIZ}/${KEY}.${ATTEMPT}`;
    expect(() => assertCtxPathBinding("deleteStagingPrefix", claimCtx, prefix)).not.toThrow();
    expect(() => assertCtxPathBinding("deleteStagingPrefix", termCtx, prefix)).toThrow(
      StorageError
    );
    expect(() =>
      assertCtxPathBinding("deleteStagingPrefix", claimCtx, `staging/${BIZ}/${KEY}`)
    ).toThrow(StorageError);
  });

  it("deleteObject rejects canonical paths for EVERY ctx (ST-23/§12.5)", () => {
    for (const ctx of [attemptCtx, scanCtx, claimCtx, termCtx]) {
      expect(() =>
        assertCtxPathBinding("deleteObject", ctx, `quarantine/${BIZ}/${KEY}`)
      ).toThrow(StorageError);
      expect(() =>
        assertCtxPathBinding("deleteObject", ctx, `clean/${BIZ}/${KEY}`)
      ).toThrow(StorageError);
    }
  });

  it("terminal-owner confined to §8.0 T1/T2 tmp paths with owner binding (ST-42)", () => {
    const good = `tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}-${UUID}`;
    expect(() => assertCtxPathBinding("deleteObject", termCtx, good)).not.toThrow();
    const bad = [
      `tmp/${BIZ}/${KEY}.tomb-cln-${RECORD}-${UUID}`, // wrong tag for ownerKind
      `tmp/${BIZ}/${KEY}.tomb-att-${RECORD}-${UUID}`, // wrong ownerId
      `tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}`, // missing uuid
      `tmp/${BIZ}/${KEY}.${ATTEMPT}`, // staging name in tmp ns
      `staging/${BIZ}/${KEY}.${ATTEMPT}`,
      `tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}-${UUID}`.replace("tomb-att", "tomb-cln"),
    ];
    for (const p of bad) {
      expect(() => assertCtxPathBinding("deleteObject", termCtx, p), p).toThrow(StorageError);
    }
  });

  it("fenced ctx tmp deletes require matching owner identity", () => {
    const attTmp = `tmp/${BIZ}/${KEY}.tomb-att-${ATTACH}-${UUID}`;
    const clnTmp = `tmp/${BIZ}/${KEY}.tomb-cln-${RECORD}-${UUID}`;
    expect(() => assertCtxPathBinding("deleteObject", scanCtx, attTmp)).not.toThrow();
    expect(() => assertCtxPathBinding("deleteObject", claimCtx, clnTmp)).not.toThrow();
    // wrong owner for the tag
    expect(() => assertCtxPathBinding("deleteObject", scanCtx, clnTmp)).toThrow(StorageError);
    expect(() =>
      assertCtxPathBinding("deleteObject", claimCtx, attTmp.replace(ATTACH, RECORD))
    ).toThrow(StorageError);
    // attempt ctx cannot delete tmp temps
    expect(() => assertCtxPathBinding("deleteObject", attemptCtx, attTmp)).toThrow(StorageError);
  });
});
