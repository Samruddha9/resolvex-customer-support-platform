import { useState, type FormEvent } from "react";
import { Check, CheckCircle2 } from "lucide-react";
import { AuthLayout } from "../../layouts/AuthLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { useAuth } from "../../app/providers/AuthProvider";
import { ApiError } from "../../services/api";
import { safeRedirectPath } from "../../lib/redirect";
import { Button } from "../../components/ui/Button";
import { Input, Select } from "../../components/ui/controls";

interface FormValues {
  businessName: string;
  ownerName: string;
  email: string;
  businessType: string;
  password: string;
  confirmPassword: string;
  terms: boolean;
}

type FormErrors = Partial<Record<keyof FormValues, string>>;

const initialValues: FormValues = {
  businessName: "",
  ownerName: "",
  email: "",
  businessType: "",
  password: "",
  confirmPassword: "",
  terms: false,
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(values: FormValues): FormErrors {
  const errors: FormErrors = {};
  if (!values.businessName.trim()) errors.businessName = "Business name is required.";
  if (!values.ownerName.trim()) errors.ownerName = "Owner full name is required.";
  if (!values.email.trim()) errors.email = "Business email is required.";
  else if (!emailPattern.test(values.email.trim())) errors.email = "Enter a valid email address.";
  if (!values.password) errors.password = "Password is required.";
  else if (values.password.length < 8) errors.password = "Password must be at least 8 characters.";
  if (!values.confirmPassword) errors.confirmPassword = "Please re-enter your password.";
  else if (values.confirmPassword !== values.password) errors.confirmPassword = "Passwords do not match.";
  if (!values.terms) errors.terms = "You must accept the Terms of Service and Privacy Policy.";
  return errors;
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <span className="font-support text-support-sm text-status-urgent" role="alert">{message}</span>;
}

export default function RegisterScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();
  const { register } = useAuth();
  const [values, setValues] = useState<FormValues>(initialValues);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const nextErrors = validate(values);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0 || pending) return;

    setPending(true);
    try {
      // Registration auto-authenticates (approved Decision 13); only
      // backend-supported fields are sent — businessType/terms are UI-only.
      await register({
        businessName: values.businessName.trim(),
        ownerName: values.ownerName.trim(),
        email: values.email.trim(),
        password: values.password,
      });
      navigate(safeRedirectPath(searchParams.get("next"), "/dashboard"));
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "EMAIL_TAKEN") {
          setErrors({ email: "An account with this email already exists." });
        } else if (err.status === 429) {
          setFormError("Too many attempts. Please wait a few minutes and try again.");
        } else {
          setFormError(err.message || "Registration failed. Please try again.");
        }
      } else {
        setFormError("Couldn't reach ResolveX. Check your connection and try again.");
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      headline="Set up your support workspace in minutes."
      subcopy="Get a dedicated ticket inbox, branded customer portal, and clear SLA tracking for your team."
      footerNote="Customer support. Under control."
      footerRight={null}
      brandSlot={
        <div className="rounded-md bg-primary/15 border border-soft-blue/25 p-space-6 flex flex-col gap-space-4 max-w-md">
          <div className="flex items-center gap-space-2">
            <CheckCircle2 className="w-5 h-5 text-soft-blue" aria-hidden="true" />
            <span className="font-card text-card-heading text-on-primary-navy">Included in every workspace</span>
          </div>
          <ul className="flex flex-col gap-space-2 font-body text-body-md text-pale-blue">
            <li className="flex items-center gap-space-2"><Check className="w-4 h-4 text-soft-blue shrink-0" aria-hidden="true" /><span>Public branded support portal</span></li>
            <li className="flex items-center gap-space-2"><Check className="w-4 h-4 text-soft-blue shrink-0" aria-hidden="true" /><span>Agent assignment &amp; internal notes</span></li>
            <li className="flex items-center gap-space-2"><Check className="w-4 h-4 text-soft-blue shrink-0" aria-hidden="true" /><span>SLA targets &amp; performance reports</span></li>
          </ul>
        </div>
      }
    >
      <div className="w-full max-w-lg bg-card border border-border rounded-lg p-space-8 flex flex-col gap-space-6">
        <>
          <header className="flex flex-col gap-space-1">
            <h2 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Create your workspace</h2>
            <p className="font-body text-body-md text-secondary-text">Start managing customer requests for your business.</p>
          </header>

          {formError && (
            <p className="font-support text-support-sm text-status-urgent" role="alert">
              {formError}
            </p>
          )}

          <form className="flex flex-col gap-space-4" onSubmit={onSubmit} noValidate>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Business name</span>
                  <Input
                    type="text"
                    placeholder="Northstar Electronics"
                    value={values.businessName}
                    onChange={(e) => set("businessName", e.target.value)}
                    aria-invalid={!!errors.businessName}
                  />
                  <FieldError message={errors.businessName} />
                </label>
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Owner full name</span>
                  <Input
                    type="text"
                    placeholder="Alex Morgan"
                    value={values.ownerName}
                    onChange={(e) => set("ownerName", e.target.value)}
                    aria-invalid={!!errors.ownerName}
                  />
                  <FieldError message={errors.ownerName} />
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Business email</span>
                  <Input
                    type="email"
                    placeholder="alex@northstarelectronics.com"
                    value={values.email}
                    onChange={(e) => set("email", e.target.value)}
                    aria-invalid={!!errors.email}
                  />
                  <FieldError message={errors.email} />
                </label>
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Business type <span className="text-secondary-text font-normal">(optional)</span></span>
                  <Select value={values.businessType} onChange={(e) => set("businessType", e.target.value)}>
                    <option value="" disabled>Select business type</option>
                    <option value="ecommerce">Online Retail / E-commerce</option>
                    <option value="services">Professional Services</option>
                    <option value="saas">Software &amp; Digital Products</option>
                    <option value="local">Local &amp; Field Services</option>
                  </Select>
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Password</span>
                  <Input
                    type="password"
                    placeholder="Minimum 8 characters"
                    value={values.password}
                    onChange={(e) => set("password", e.target.value)}
                    aria-invalid={!!errors.password}
                  />
                  <FieldError message={errors.password} />
                </label>
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Confirm password</span>
                  <Input
                    type="password"
                    placeholder="Re-enter password"
                    value={values.confirmPassword}
                    onChange={(e) => set("confirmPassword", e.target.value)}
                    aria-invalid={!!errors.confirmPassword}
                  />
                  <FieldError message={errors.confirmPassword} />
                </label>
              </div>

              <div className="flex flex-col gap-space-1">
                <label className="flex items-start gap-space-2 pt-space-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={values.terms}
                    onChange={(e) => set("terms", e.target.checked)}
                    aria-invalid={!!errors.terms}
                    className="mt-0.5 rounded border-border-strong text-primary focus:ring-primary"
                  />
                  <span className="font-support text-support-md text-secondary-text">
                    I agree to the ResolveX <a href="#terms" className="text-primary hover:underline">Terms of Service</a> and <a href="#privacy" className="text-primary hover:underline">Privacy Policy</a>.
                  </span>
                </label>
                <FieldError message={errors.terms} />
              </div>

              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? "Creating workspace…" : "Create workspace"}
              </Button>
            </form>
        </>

        <footer className="pt-space-4 border-t border-border text-center">
          <p className="font-body text-body-md text-secondary-text">
            Already have a ResolveX workspace?{" "}
            <Link to="/login" className="font-label text-label-lg text-primary hover:underline">Sign in</Link>
          </p>
        </footer>
      </div>
    </AuthLayout>
  );
}
