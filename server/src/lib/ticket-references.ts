import { Prisma } from "@prisma/client";

/**
 * Per-business sequential ticket references ("RX-00001").
 *
 * Generation uses the TicketSequence counter row: a single
 * INSERT ... ON CONFLICT DO UPDATE ... RETURNING executed inside the
 * caller's transaction. The row-level lock serializes concurrent
 * creations, so each committed ticket receives a distinct value.
 * Five digits are a minimum display width; larger values expand
 * naturally (RX-100000).
 */

const MIN_SEQUENCE = 1;

export function formatTicketReference(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < MIN_SEQUENCE) {
    throw new RangeError(
      `Ticket sequence must be an integer >= ${MIN_SEQUENCE}, got ${sequence}`
    );
  }
  return `RX-${String(sequence).padStart(5, "0")}`;
}

/**
 * Atomically increments the business's ticket sequence and returns the
 * next reference. Must be called inside a transaction (or with the
 * Prisma client, which is transaction-compatible for a single statement)
 * so the increment and the ticket insert commit or roll back together.
 */
export async function nextTicketReference(
  tx: Prisma.TransactionClient,
  businessId: string
): Promise<string> {
  const rows = await tx.$queryRaw<{ lastValue: number }[]>(Prisma.sql`
    INSERT INTO "TicketSequence" ("businessId", "lastValue")
    VALUES (${businessId}, 1)
    ON CONFLICT ("businessId")
    DO UPDATE SET "lastValue" = "TicketSequence"."lastValue" + 1
    RETURNING "lastValue"
  `);

  const lastValue = rows[0]?.lastValue;
  if (typeof lastValue !== "number") {
    throw new Error("Failed to allocate a ticket reference sequence value.");
  }
  return formatTicketReference(lastValue);
}
