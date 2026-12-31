import type { Business, Membership, User } from "@prisma/client";
import type { CustomerAuthContext } from "../modules/customer-auth/customer-auth.service";

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
    membership?: Membership & { business?: Business };
    sessionToken?: string;
    customerAuth?: CustomerAuthContext;
    publicBusinessId?: string;
    publicIdempotencyKey?: string;
  }
}
