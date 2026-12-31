import { describe, expect, it } from "vitest";
import {
  EMPTY_SUBMISSION_FORM,
  submissionFormToInput,
  validateSubmissionForm,
  SUBMISSION_FIELD_LIMITS,
} from "./submissionForm";

const valid = {
  name: "Sarah Johnson",
  email: "sarah@example.com",
  subject: "Cannot log in",
  description: "The login page loops forever.",
  category: "" as const,
};

describe("validateSubmissionForm", () => {
  it("accepts a minimal valid form", () => {
    expect(validateSubmissionForm(valid)).toEqual({});
  });

  it("requires name, email, subject and description", () => {
    const errors = validateSubmissionForm(EMPTY_SUBMISSION_FORM);
    expect(errors.name).toBeTruthy();
    expect(errors.email).toBeTruthy();
    expect(errors.subject).toBeTruthy();
    expect(errors.description).toBeTruthy();
  });

  it("trims whitespace before validating", () => {
    expect(
      validateSubmissionForm({ ...valid, name: "  Sarah  ", subject: "  Hi  " })
    ).toEqual({});
  });

  it("rejects malformed and over-long emails", () => {
    expect(
      validateSubmissionForm({ ...valid, email: "not-an-email" }).email
    ).toBeTruthy();
    expect(
      validateSubmissionForm({
        ...valid,
        email: `${"a".repeat(250)}@x.com`,
      }).email
    ).toBeTruthy();
    expect(
      validateSubmissionForm({
        ...valid,
        email: "a".repeat(SUBMISSION_FIELD_LIMITS.email + 10),
      }).email
    ).toBeTruthy();
  });

  it("enforces backend field limits", () => {
    expect(
      validateSubmissionForm({
        ...valid,
        name: "n".repeat(SUBMISSION_FIELD_LIMITS.name + 1),
      }).name
    ).toBeTruthy();
    expect(
      validateSubmissionForm({
        ...valid,
        subject: "s".repeat(SUBMISSION_FIELD_LIMITS.subject + 1),
      }).subject
    ).toBeTruthy();
    expect(
      validateSubmissionForm({
        ...valid,
        description: "d".repeat(SUBMISSION_FIELD_LIMITS.description + 1),
      }).description
    ).toBeTruthy();
  });
});

describe("submissionFormToInput", () => {
  it("trims fields and omits an empty category", () => {
    expect(
      submissionFormToInput({ ...valid, name: "  Sarah  ", category: "" })
    ).toEqual({
      name: "Sarah",
      email: "sarah@example.com",
      subject: "Cannot log in",
      description: "The login page loops forever.",
    });
  });

  it("includes a selected category", () => {
    expect(
      submissionFormToInput({ ...valid, category: "BILLING" }).category
    ).toBe("BILLING");
  });
});
