import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "md" | "lg" | "xl";
}

const widths = { md: "max-w-md", lg: "max-w-2xl", xl: "max-w-4xl" } as const;

export function Modal({ open, onClose, title, children, footer, width = "md" }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-space-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-primary-navy/50" onClick={onClose} aria-hidden="true" />
      <div className={`relative w-full ${widths[width]} bg-card border border-border rounded-panel shadow-subtle max-h-[90vh] flex flex-col`}>
        <header className="flex items-center justify-between px-space-6 py-space-4 border-b border-border">
          <h2 className="font-card text-card-heading text-on-card">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-space-1 rounded text-secondary-text hover:text-on-card hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="w-5 h-5" />
          </button>
        </header>
        <div className="px-space-6 py-space-4 overflow-y-auto">{children}</div>
        {footer && <footer className="px-space-6 py-space-4 border-t border-border flex justify-end gap-space-2">{footer}</footer>}
      </div>
    </div>
  );
}
