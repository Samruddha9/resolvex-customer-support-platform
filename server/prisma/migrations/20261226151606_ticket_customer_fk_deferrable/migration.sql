-- AlterForeignKey
-- Prisma schema expresses the Ticket -> Customer relation as onDelete: NoAction.
-- The database constraint is intentionally DEFERRABLE INITIALLY DEFERRED:
-- the referential check runs at COMMIT, so Business-level cascade deletes
-- cannot fail due to FK trigger ordering, while deleting a Customer that is
-- still referenced by Ticket rows remains rejected at commit time.

-- DropForeignKey
ALTER TABLE "Ticket" DROP CONSTRAINT "Ticket_customerId_fkey";

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
