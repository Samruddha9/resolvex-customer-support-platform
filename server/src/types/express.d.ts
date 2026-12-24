import type { Business, Membership, User } from "@prisma/client";

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
    membership?: Membership & { business?: Business };
    sessionToken?: string;
  }
}
