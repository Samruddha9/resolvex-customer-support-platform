import { apiFetch } from "./api";
import type {
  CustomerCreateInput,
  CustomerDetail,
  CustomerListQuery,
  CustomerListResponse,
  CustomerMutationResponse,
  CustomerUpdateInput,
} from "../types/customer";

/**
 * Customer Management API service (Phase 4C backend contract).
 * Session cookie auth via credentials: "include" in apiFetch.
 * OWNER-only mutations; AGENT is read-only. `archived=true` is OWNER-only —
 * the backend returns 403 if an AGENT requests it.
 */
export const customersService = {
  listCustomers(query: CustomerListQuery = {}): Promise<CustomerListResponse> {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.page !== undefined) params.set("page", String(query.page));
    if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
    if (query.archived !== undefined) params.set("archived", String(query.archived));
    const qs = params.toString();
    return apiFetch<CustomerListResponse>(`/customers${qs ? `?${qs}` : ""}`);
  },

  getCustomerById(customerId: string): Promise<{ customer: CustomerDetail }> {
    return apiFetch<{ customer: CustomerDetail }>(
      `/customers/${encodeURIComponent(customerId)}`
    );
  },

  createCustomer(input: CustomerCreateInput): Promise<CustomerMutationResponse> {
    return apiFetch<CustomerMutationResponse>("/customers", { body: input });
  },

  updateCustomer(
    customerId: string,
    input: CustomerUpdateInput
  ): Promise<CustomerMutationResponse> {
    return apiFetch<CustomerMutationResponse>(
      `/customers/${encodeURIComponent(customerId)}`,
      { method: "PATCH", body: input }
    );
  },

  archiveCustomer(customerId: string): Promise<CustomerMutationResponse> {
    return apiFetch<CustomerMutationResponse>(
      `/customers/${encodeURIComponent(customerId)}/archive`,
      { method: "POST" }
    );
  },

  restoreCustomer(customerId: string): Promise<CustomerMutationResponse> {
    return apiFetch<CustomerMutationResponse>(
      `/customers/${encodeURIComponent(customerId)}/restore`,
      { method: "POST" }
    );
  },
};
