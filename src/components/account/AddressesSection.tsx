import type { FormEvent, ReactElement } from 'react';
import { useEffect, useState } from 'react';
import {
  listAddresses,
  saveAddress,
  deleteAddress,
  setDefaultAddress,
  validateAddress,
} from '../../services/account/addressService';
import { errorText } from '../../utils/errors';
import CountrySelect from '../common/CountrySelect';
import { getAddressRequirements, getCountryName, normalizeCountryCode } from '../../data/countries';
const EMPTY = {
  label: 'Home',
  firstName: '',
  lastName: '',
  company: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  region: '',
  postalCode: '',
  country: 'LY',
  phone: '',
  isDefault: false,
};
type AddressForm = {
  label: string;
  firstName: string;
  lastName: string;
  company: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string;
  isDefault: boolean;
};

const addressId = (row: Record<string, unknown>) =>
  typeof row.id === 'string' ? row.id.trim() : '';

const fromDb = (a: Record<string, unknown>): AddressForm => ({
  label: String(a.label || 'Home'),
  firstName: String(a.first_name || ''),
  lastName: String(a.last_name || ''),
  company: String(a.company || ''),
  addressLine1: String(a.address_line_1 || ''),
  addressLine2: String(a.address_line_2 || ''),
  city: String(a.city || ''),
  region: String(a.region || ''),
  postalCode: String(a.postal_code || ''),
  country: String(normalizeCountryCode(String(a.country || 'LY')) || 'LY'),
  phone: String(a.phone || ''),
  isDefault: Boolean(a.is_default),
});
export default function AddressesSection({
  userId,
  pick,
  language,
}: {
  userId: string;
  pick: (value: unknown) => string;
  language?: string;
}): ReactElement {
  const [list, setList] = useState<Array<Record<string, unknown>>>([]),
    [form, setForm] = useState<AddressForm>(EMPTY),
    [editing, setEditing] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [message, setMessage] = useState('');
  const explain = (err: unknown) => {
    if (err instanceof Error && err.message === 'address_limit')
      return pick({
        en: 'You have 30 addresses. Remove one before adding another.',
        ar: 'عندك 30 عنوان. احذف عنوان قبل ما تضيف غيره.',
      });
    if (err instanceof Error && err.message === 'address_not_found')
      return pick({
        en: 'This address no longer exists. Refresh your address book.',
        ar: 'العنوان هذا انحذف. حدّث قائمة العناوين.',
      });
    return errorText(err, language);
  };
  const load = async (signal?: AbortSignal) => {
    setLoading(true);
    setMessage('');
    try {
      setList(await listAddresses(userId, { ...(signal ? { signal } : {}) }));
      return true;
    } catch (e) {
      if (!signal?.aborted) {
        setList([]);
        setMessage(explain(e));
      }
      return false;
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [userId]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = validateAddress(form as Record<string, unknown>);
    setErrors(v.errors);
    if (!v.valid) return;
    setBusy(true);
    try {
      await saveAddress(userId, form as Record<string, unknown>, editing || undefined);
      setForm(EMPTY);
      setEditing(null);
      if (await load()) setMessage(pick({ en: 'Address saved.', ar: 'تم حفظ العنوان.' }));
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };
  const edit = (a: Record<string, unknown>) => {
    const id = addressId(a);
    if (!id) return;
    setEditing(id);
    setForm(fromDb(a));
    setErrors({});
  };
  const remove = async (id: string) => {
    if (!id) return;
    if (!confirm(pick({ en: 'Delete this address?', ar: 'حذف هذا العنوان؟' }))) return;
    setBusy(true);
    try {
      await deleteAddress(userId, id);
      if (editing === id) {
        setEditing(null);
        setForm(EMPTY);
        setErrors({});
      }
      if (await load()) setMessage(pick({ en: 'Address deleted.', ar: 'تم حذف العنوان.' }));
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };
  const makeDefault = async (id: string) => {
    if (!id) return;
    setBusy(true);
    try {
      setList(await setDefaultAddress(userId, id));
      setMessage(pick({ en: 'Default address updated.', ar: 'تم تغيير العنوان الافتراضي.' }));
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="address-section" data-clarity-mask="true">
      <div className="account-section-heading">
        <div>
          <h2>{pick({ en: 'Saved addresses', ar: 'العناوين المحفوظة' })}</h2>
          <p>
            {pick({
              en: 'Manage delivery addresses. These details are never sent to analytics.',
              ar: 'أدر عناوين التوصيل. لا تُرسل هذه البيانات إلى التحليلات.',
            })}
          </p>
        </div>
      </div>
      {loading ? (
        <p role="status">{pick({ en: 'Loading addresses…', ar: 'جارٍ تحميل العناوين…' })}</p>
      ) : list.length === 0 ? (
        <div className="account-empty">
          <h3>{pick({ en: 'No saved addresses', ar: 'لا توجد عناوين محفوظة' })}</h3>
          <p>
            {pick({
              en: 'Add an address when you are ready. Guest checkout remains available.',
              ar: 'أضف عنوانًا عندما تكون جاهزًا. يظل الدفع كضيف متاحًا.',
            })}
          </p>
        </div>
      ) : (
        <div className="address-grid">
          {list.map((a) => (
            <article key={String(a.id)} className="address-card">
              <div>
                <strong>
                  {String(a.label || '')}
                  {a.is_default ? ` · ${pick({ en: 'Default', ar: 'افتراضي' })}` : ''}
                </strong>
                <p>
                  {String(a.first_name || '')} {String(a.last_name || '')}
                  <br />
                  {String(a.address_line_1 || '')}
                  {a.address_line_2 ? (
                    <>
                      <br />
                      {String(a.address_line_2)}
                    </>
                  ) : null}
                  <br />
                  {String(a.city || '')}, {String(a.region || '')} {String(a.postal_code || '')}
                  <br />
                  {getCountryName(String(a.country || ''), language)}
                </p>
              </div>
              <div className="address-actions">
                <button type="button" disabled={busy || !addressId(a)} onClick={() => edit(a)}>
                  {pick({ en: 'Edit', ar: 'تعديل' })}
                </button>
                {!a.is_default && (
                  <button
                    type="button"
                    disabled={busy || !addressId(a)}
                    onClick={() => void makeDefault(addressId(a))}
                  >
                    {pick({ en: 'Set default', ar: 'تعيين افتراضي' })}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !addressId(a)}
                  onClick={() => {
                    void remove(addressId(a));
                  }}
                >
                  {pick({ en: 'Delete', ar: 'حذف' })}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      <form
        className="account-form address-form"
        onSubmit={(event) => {
          void submit(event);
        }}
        noValidate
      >
        <h3>
          {editing
            ? pick({ en: 'Edit address', ar: 'تعديل العنوان' })
            : pick({ en: 'Add address', ar: 'إضافة عنوان' })}
        </h3>
        <div className="form-grid">
          <Field
            name="label"
            label={pick({ en: 'Label', ar: 'التسمية' })}
            value={form.label}
            set={setForm}
            form={form}
            auto="section-shipping address-level1"
          />
          <Field
            name="firstName"
            label={pick({ en: 'First name', ar: 'الاسم الأول' })}
            value={form.firstName}
            set={setForm}
            form={form}
            error={errors.firstName}
            auto="shipping given-name"
          />
          <Field
            name="lastName"
            label={pick({ en: 'Last name', ar: 'اسم العائلة' })}
            value={form.lastName}
            set={setForm}
            form={form}
            error={errors.lastName}
            auto="shipping family-name"
          />
          <Field
            name="company"
            label={pick({ en: 'Company (optional)', ar: 'الشركة (اختياري)' })}
            value={form.company}
            set={setForm}
            form={form}
            auto="shipping organization"
          />
          <Field
            name="addressLine1"
            label={pick({ en: 'Address line 1', ar: 'العنوان 1' })}
            value={form.addressLine1}
            set={setForm}
            form={form}
            error={errors.addressLine1}
            auto="shipping address-line1"
          />
          <Field
            name="addressLine2"
            label={pick({ en: 'Address line 2 (optional)', ar: 'العنوان 2 (اختياري)' })}
            value={form.addressLine2}
            set={setForm}
            form={form}
            auto="shipping address-line2"
          />
          <Field
            name="city"
            label={pick({ en: 'City', ar: 'المدينة' })}
            value={form.city}
            set={setForm}
            form={form}
            error={errors.city}
            auto="shipping address-level2"
          />
          <Field
            name="region"
            label={pick({ en: 'State / region', ar: 'الولاية / المنطقة' })}
            value={form.region}
            set={setForm}
            form={form}
            error={errors.region}
            auto="shipping address-level1"
          />
          <Field
            name="postalCode"
            label={pick({ en: 'Postal code', ar: 'الرمز البريدي' })}
            value={form.postalCode}
            set={setForm}
            form={form}
            error={errors.postalCode}
            auto="shipping postal-code"
            inputMode="text"
          />
          <label htmlFor="address-country">
            {pick({ en: 'Country', ar: 'الدولة' })}
            <CountrySelect
              id="address-country"
              value={form.country}
              onChange={(country) => {
                const requirements = getAddressRequirements(country);
                setForm((current) => ({
                  ...current,
                  country,
                  postalCode: requirements?.postalCodeRequired ? current.postalCode : '',
                }));
              }}
              required
              {...(errors.country ? { 'aria-describedby': 'address-country-error' } : {})}
            />
            {errors.country && (
              <span id="address-country-error" className="field-error" role="alert">
                {pick({ en: 'Select a valid country.', ar: 'اختر دولة صالحة.' })}
              </span>
            )}
          </label>
          <Field
            name="phone"
            label={pick({ en: 'Delivery phone (optional)', ar: 'هاتف التوصيل (اختياري)' })}
            value={form.phone}
            set={setForm}
            form={form}
            auto="shipping tel"
            inputMode="tel"
          />
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={form.isDefault}
            onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
          />
          {pick({ en: 'Make this my default address', ar: 'اجعل هذا عنواني الافتراضي' })}
        </label>
        <div className="form-actions">
          <button className="btn-primary" disabled={busy || loading}>
            {busy
              ? pick({ en: 'Saving…', ar: 'جارٍ الحفظ…' })
              : pick({ en: 'Save address', ar: 'حفظ العنوان' })}
          </button>
          {editing && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setEditing(null);
                setForm(EMPTY);
              }}
            >
              {pick({ en: 'Cancel', ar: 'إلغاء' })}
            </button>
          )}
        </div>
      </form>
      {message && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
    </section>
  );
}
function Field({
  name,
  label,
  value,
  set,
  form,
  error = '',
  auto = '',
  inputMode,
  maxLength = 180,
}: {
  name: keyof AddressForm;
  label: string;
  value: string;
  set: (next: AddressForm) => void;
  form: AddressForm;
  error?: string | undefined;
  auto?: string | undefined;
  inputMode?:
    'text' | 'tel' | 'search' | 'email' | 'url' | 'numeric' | 'decimal' | 'none' | undefined;
  maxLength?: number | undefined;
}) {
  const id = `address-${name}`;
  return (
    <label htmlFor={id}>
      {label}
      <input
        id={id}
        name={name}
        value={value}
        onChange={(e) => set({ ...form, [name]: e.target.value })}
        autoComplete={auto}
        inputMode={inputMode}
        maxLength={maxLength || 180}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <span id={`${id}-error`} className="field-error" role="alert">
          {error === 'required' ? 'Required' : 'Invalid value'}
        </span>
      )}
    </label>
  );
}
