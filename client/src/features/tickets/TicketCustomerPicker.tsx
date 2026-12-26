import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import type { CustomerListItem } from "../../types/customer";

/**
 * Searchable customer picker for the Create Ticket form.
 * Shows either a selected-customer summary or a search input with a
 * dropdown of active customers (name + email). Archived customers never
 * appear — the backend list endpoint returns ACTIVE customers only.
 *
 * Keyboard model: the combobox input opens the listbox; options use a
 * roving tabindex so Tab reaches the active option, ArrowUp/ArrowDown move
 * between options, Enter/Space selects, and Escape closes. Focus stays
 * inside the picker while the listbox is open (blur containment).
 */

export interface TicketCustomerPickerProps {
  id: string;
  /** id of the element that labels the picker (replaces htmlFor). */
  labelledBy?: string;
  /** id(s) of elements describing the control (validation errors). */
  describedBy?: string;
  required?: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  customers: CustomerListItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selected: CustomerListItem | null;
  onSelect: (customer: CustomerListItem) => void;
  onClear: () => void;
}

export function TicketCustomerPicker({
  id,
  labelledBy,
  describedBy,
  required,
  query,
  onQueryChange,
  customers,
  loading,
  error,
  onRetry,
  selected,
  onSelect,
  onClear,
}: TicketCustomerPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = `${id}-listbox`;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const changeButtonRef = useRef<HTMLButtonElement>(null);
  const prevSelected = useRef(selected);
  // Set when Escape programmatically refocuses the input so onFocus does
  // not immediately reopen the listbox.
  const skipOpenOnFocus = useRef(false);

  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  const optionCount = customers.length;
  // Clamp the active option at render time when results shrink.
  const safeActiveIndex = Math.min(activeIndex, Math.max(0, optionCount - 1));

  // Predictable focus after selection state changes:
  // select → focus the Change button; clear → focus the search input.
  useEffect(() => {
    const wasSelected = prevSelected.current !== null;
    const isSelected = selected !== null;
    if (wasSelected !== isSelected) {
      if (isSelected) changeButtonRef.current?.focus();
      else inputRef.current?.focus();
    }
    prevSelected.current = selected;
  }, [selected]);

  const closeAndFocusInput = () => {
    setOpen(false);
    // Only flag when focus must move; if the input is already focused the
    // flag would linger and suppress the next genuine focus-open.
    if (document.activeElement !== inputRef.current) {
      skipOpenOnFocus.current = true;
      inputRef.current?.focus();
    }
  };

  const selectAt = (index: number) => {
    const customer = customers[index];
    if (!customer) return;
    onSelect(customer);
    setOpen(false);
  };

  const focusOption = (index: number) => {
    if (index < 0 || index >= optionCount) return;
    setActiveIndex(index);
    document.getElementById(optionId(index))?.focus();
  };

  const handleOptionKeyDown = (e: KeyboardEvent<HTMLElement>, index: number) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusOption((index + 1) % optionCount);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusOption((index - 1 + optionCount) % optionCount);
        break;
      case "Home":
        e.preventDefault();
        focusOption(0);
        break;
      case "End":
        e.preventDefault();
        focusOption(optionCount - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        selectAt(index);
        break;
      case "Escape":
        e.preventDefault();
        closeAndFocusInput();
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActiveIndex(0);
        } else {
          focusOption(safeActiveIndex);
        }
        break;
      case "ArrowUp":
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActiveIndex(Math.max(0, optionCount - 1));
          focusOption(Math.max(0, optionCount - 1));
        } else {
          focusOption(Math.max(0, safeActiveIndex - 1));
        }
        break;
      case "Enter":
        if (open && optionCount > 0) {
          e.preventDefault();
          selectAt(safeActiveIndex);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          closeAndFocusInput();
        }
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  if (selected) {
    return (
      <div
        role="group"
        aria-labelledby={labelledBy}
        className="flex items-center justify-between gap-space-3 rounded border border-border bg-surface px-space-3 py-space-2"
      >
        <div className="min-w-0">
          <p className="font-body text-body-medium text-on-card truncate">{selected.name}</p>
          <p className="font-support text-support-sm text-secondary-text truncate">
            {selected.email ?? "No email on file"}
          </p>
        </div>
        <div className="flex items-center gap-space-2 shrink-0">
          <button
            ref={changeButtonRef}
            type="button"
            onClick={() => {
              onClear();
              setOpen(true);
            }}
            className="rounded border border-border bg-card px-space-3 py-1 font-label text-label-lg text-on-card hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Change
          </button>
          <button
            type="button"
            onClick={onClear}
            aria-label="Clear selected customer"
            className="rounded p-1 text-secondary-text hover:bg-subtle hover:text-on-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      className="relative"
      onBlur={(e) => {
        // Keep the listbox open while focus moves within the picker
        // (input ↔ options ↔ retry); close only when focus truly leaves.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-space-3 top-1/2 -translate-y-1/2 w-4 h-4 text-secondary-text"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder="Search customers by name or email…"
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
            setOpen(true);
            setActiveIndex(0);
          }}
          onFocus={() => {
            if (skipOpenOnFocus.current) {
              skipOpenOnFocus.current = false;
              return;
            }
            setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          className="w-full rounded border border-border bg-card pl-space-9 pr-space-3 py-space-2 font-body text-body-medium text-on-card placeholder:text-secondary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      </div>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Matching customers"
          className="absolute z-30 mt-1 w-full max-h-64 overflow-y-auto rounded border border-border bg-card shadow-md"
        >
          {loading && (
            <li className="px-space-3 py-space-2 font-body text-body-medium text-secondary-text">
              Searching customers…
            </li>
          )}
          {!loading && error && (
            <li className="px-space-3 py-space-2 flex items-center justify-between gap-space-2">
              <span className="font-body text-body-medium text-status-urgent">{error}</span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onRetry}
                className="font-label text-label-lg text-primary underline"
              >
                Retry
              </button>
            </li>
          )}
          {!loading && !error && customers.length === 0 && (
            <li className="px-space-3 py-space-2 font-body text-body-medium text-secondary-text">
              No customers found.
            </li>
          )}
          {!loading &&
            !error &&
            customers.map((customer, i) => (
              <li
                key={customer.customerId}
                id={optionId(i)}
                role="option"
                aria-selected={i === safeActiveIndex}
                tabIndex={i === safeActiveIndex ? 0 : -1}
                onClick={() => selectAt(i)}
                onKeyDown={(e) => handleOptionKeyDown(e, i)}
                onFocus={() => setActiveIndex(i)}
                className={`cursor-pointer px-space-3 py-space-2 hover:bg-subtle focus-visible:outline-none ${
                  i === safeActiveIndex ? "bg-subtle" : ""
                }`}
              >
                <span className="block font-body text-body-medium text-on-card truncate">
                  {customer.name}
                </span>
                <span className="block font-support text-support-sm text-secondary-text truncate">
                  {customer.email ?? "No email on file"}
                </span>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
