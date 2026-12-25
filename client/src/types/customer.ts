/**
 * Customer Management DTOs — Phase 4C backend contract.
 * Base: GET/POST /api/v1/customers, GET/PATCH /api/v1/customers/:customerId,
 * POST /api/v1/customers/:customerId/archive|restore.
 */

export type CustomerStatus = "ACTIVE" | "ARCHIVED";

/**
 * Customer list item — returned by GET /customers and embedded in mutation
 * responses. Never contains `notes` (internal, OWNER-only on detail).
 */
export interface CustomerListItem {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  status: CustomerStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Customer detail — GET /customers/:customerId and mutation responses.
 * `notes` is present only for OWNER responses; AGENT responses omit the key
 * entirely, so it is declared optional (never assume it exists).
 */
export interface CustomerDetail extends CustomerListItem {
  notes?: string | null;
}

/** GET /customers response envelope. */
export interface CustomerListResponse {
  customers: CustomerListItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** Single-customer mutation response envelope ({ customer }). */
export interface CustomerMutationResponse {
  customer: CustomerDetail;
}

/** POST /customers request body. Optional fields may be null or omitted. */
export interface CustomerCreateInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  notes?: string | null;
}

/**
 * PATCH /customers/:customerId request body.
 * Omitted fields remain unchanged; explicit null clears an optional field.
 * Lifecycle fields (status, archivedAt) are not accepted by the backend.
 */
export interface CustomerUpdateInput {
  name?: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  notes?: string | null;
}

/** Query params for GET /customers. `archived=true` is OWNER-only. */
export interface CustomerListQuery {
  q?: string;
  page?: number;
  pageSize?: number;
  archived?: boolean;
}
