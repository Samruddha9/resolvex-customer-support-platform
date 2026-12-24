import { forwardRef, type ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "navy";
type Size = "sm" | "md" | "lg";

const variantClasses: Record<Variant, string> = {
  primary:
    "bg-primary text-on-primary hover:bg-primary-hover focus-visible:ring-primary",
  secondary:
    "bg-card text-on-card border border-border hover:bg-subtle focus-visible:ring-primary",
  ghost: "bg-transparent text-on-card hover:bg-subtle focus-visible:ring-primary",
  danger:
    "bg-status-urgent text-on-status-urgent hover:bg-status-urgent-text focus-visible:ring-status-urgent",
  navy: "bg-primary-navy text-on-primary-navy hover:bg-primary-navy/90 focus-visible:ring-primary-navy",
};

const sizeClasses: Record<Size, string> = {
  sm: "px-space-4 py-1.5 text-support-md",
  md: "px-space-4 py-space-2 font-label text-label-lg",
  lg: "px-space-6 py-space-2 font-label text-label-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = "primary", size = "md", className = "", type = "button", ...rest }, ref) => (
    <button
      ref={ref}
      type={type}
      className={`inline-flex items-center justify-center gap-space-2 rounded font-label transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 disabled:pointer-events-none ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...rest}
    />
  )
);
Button.displayName = "Button";
