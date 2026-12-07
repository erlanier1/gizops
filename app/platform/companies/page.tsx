'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createClientComponentClient } from '@supabase/auth-helpers-nextjs';
import { AlertCircle, Building2, CheckCircle2, Clock, CreditCard, Loader2, Mail, Plus, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { Toast } from '@/components/ui/toast';
import { useUser } from '@/lib/auth-context';
import { APP_MODULES, Industry, ModuleKey, labelsForIndustry } from '@/lib/modules';
import { useAccountScope } from '@/lib/account-scope';

type AccountModuleRow = {
  module_key: ModuleKey;
  enabled: boolean;
};

type AccountRow = {
  id: string;
  name: string;
  slug: string;
  is_active: boolean;
  owner_contact_name: string | null;
  owner_contact_email: string | null;
  industry: Industry;
  label_overrides: Partial<Record<ModuleKey, string>>;
  billing_provider: 'stripe' | 'square' | 'paypal' | 'manual';
  billing_status: 'manual' | 'trialing' | 'active' | 'past_due' | 'canceled';
  plan_name: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_payment_link: string | null;
  square_location_id: string | null;
  paypal_merchant_id: string | null;
  created_at: string;
  business_profiles?: Array<{
    business_name: string | null;
    contact_email: string | null;
    contact_phone: string | null;
    brand_tagline: string | null;
  }>;
  account_modules?: AccountModuleRow[];
};

type BillingForm = Pick<AccountRow,
  | 'billing_provider'
  | 'billing_status'
  | 'plan_name'
  | 'stripe_customer_id'
  | 'stripe_subscription_id'
  | 'stripe_payment_link'
  | 'square_location_id'
  | 'paypal_merchant_id'
>;

type CompanyForm = {
  name: string;
  slug: string;
  industry: Industry;
  owner_contact_name: string;
  owner_contact_email: string;
  contact_phone: string;
  brand_tagline: string;
};

const initialForm: CompanyForm = {
  name: '',
  slug: '',
  industry: 'food_service',
  owner_contact_name: '',
  owner_contact_email: '',
  contact_phone: '',
  brand_tagline: '',
};

const inputClass = 'w-full rounded-lg bg-coal border border-line px-3 py-2.5 text-sm text-cream placeholder-mist/40 focus:border-ember focus:outline-none focus:ring-1 focus:ring-ember transition-colors';
const labelClass = 'block text-xs font-medium text-mist mb-1.5';

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
}

function moduleSummary(rows: AccountModuleRow[] | undefined) {
  if (!rows || rows.length === 0) return 'All modules until setup is complete';
  const enabled = rows.filter(row => row.enabled).map(row => APP_MODULES.find(module => module.key === row.module_key)?.label).filter(Boolean);
  return enabled.length ? enabled.join(', ') : 'No paid modules enabled';
}

function parseLabelOverrides(value: unknown): Partial<Record<ModuleKey, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Partial<Record<ModuleKey, string>>;
}

function withBillingDefaults(account: Partial<AccountRow>): AccountRow {
  return {
    id: account.id ?? '',
    name: account.name ?? '',
    slug: account.slug ?? '',
    is_active: account.is_active ?? true,
    owner_contact_name: account.owner_contact_name ?? null,
    owner_contact_email: account.owner_contact_email ?? null,
    industry: account.industry ?? 'food_service',
    label_overrides: parseLabelOverrides(account.label_overrides),
    billing_provider: account.billing_provider ?? 'stripe',
    billing_status: account.billing_status ?? 'manual',
    plan_name: account.plan_name ?? null,
    stripe_customer_id: account.stripe_customer_id ?? null,
    stripe_subscription_id: account.stripe_subscription_id ?? null,
    stripe_payment_link: account.stripe_payment_link ?? null,
    square_location_id: account.square_location_id ?? null,
    paypal_merchant_id: account.paypal_merchant_id ?? null,
    created_at: account.created_at ?? '',
    business_profiles: account.business_profiles ?? [],
    account_modules: account.account_modules ?? [],
  };
}

function billingFormFromAccount(account: AccountRow): BillingForm {
  return {
    billing_provider: account.billing_provider ?? 'stripe',
    billing_status: account.billing_status ?? 'manual',
    plan_name: account.plan_name ?? '',
    stripe_customer_id: account.stripe_customer_id ?? '',
    stripe_subscription_id: account.stripe_subscription_id ?? '',
    stripe_payment_link: account.stripe_payment_link ?? '',
    square_location_id: account.square_location_id ?? '',
    paypal_merchant_id: account.paypal_merchant_id ?? '',
  };
}

function billingNoticeFor(billing: BillingForm) {
  if (billing.billing_status === 'past_due') {
    return {
      tone: 'urgent',
      title: 'Past due payment',
      message: 'Follow up with the company owner and use the saved payment link to collect before changing module access.',
    };
  }

  if (billing.billing_status === 'active') {
    return {
      tone: 'upcoming',
      title: 'Upcoming payment reminder',
      message: 'Check the subscription in Stripe and remind the owner before the next renewal date.',
    };
  }

  if (billing.billing_status === 'trialing') {
    return {
      tone: 'upcoming',
      title: 'Trial ending reminder',
      message: 'Confirm the trial end date and send the owner a reminder before the first paid invoice.',
    };
  }

  return null;
}

export default function PlatformCompaniesPage() {
  const supabase = createClientComponentClient();
  const router = useRouter();
  const { isSuperAdmin, loading: authLoading } = useUser();
  const { refreshAccounts, setSelectedAccountId } = useAccountScope();
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState<Record<string, boolean>>({});
  const [invitingOwner, setInvitingOwner] = useState<Record<string, boolean>>({});
  const [savingBilling, setSavingBilling] = useState<Record<string, boolean>>({});
  const [savingCustomization, setSavingCustomization] = useState<Record<string, boolean>>({});
  const [ownerInviteForms, setOwnerInviteForms] = useState<Record<string, { full_name: string; email: string }>>({});
  const [billingForms, setBillingForms] = useState<Record<string, BillingForm>>({});
  const [customizationForms, setCustomizationForms] = useState<Record<string, { industry: Industry; label_overrides: Partial<Record<ModuleKey, string>> }>>({});
  const [selectedModules, setSelectedModules] = useState<ModuleKey[]>(['meal_prep', 'pos', 'inventory', 'contacts']);
  const [form, setForm] = useState<CompanyForm>(initialForm);
  const slugEdited = useRef(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const selectedSet = useMemo(() => new Set(selectedModules), [selectedModules]);

  const fetchAccounts = useCallback(async () => {
    setLoading(true);

    const accountSelect = `
      id,
      name,
      slug,
      is_active,
      owner_contact_name,
      owner_contact_email,
      industry,
      label_overrides,
      billing_provider,
      billing_status,
      plan_name,
      stripe_customer_id,
      stripe_subscription_id,
      stripe_payment_link,
      square_location_id,
      paypal_merchant_id,
      created_at,
      business_profiles ( business_name, contact_email, contact_phone, brand_tagline ),
      account_modules ( module_key, enabled )
    `;

    const fallbackSelect = `
      id,
      name,
      slug,
      is_active,
      owner_contact_name,
      owner_contact_email,
      created_at,
      business_profiles ( business_name, contact_email, contact_phone, brand_tagline ),
      account_modules ( module_key, enabled )
    `;

    let result = await supabase
      .from('accounts')
      .select(accountSelect)
      .order('created_at', { ascending: false });

    if (result.error && result.error.message.toLowerCase().includes('column')) {
      const fallback = await supabase
        .from('accounts')
        .select(fallbackSelect)
        .order('created_at', { ascending: false });

      result = fallback as typeof result;

      if (!fallback.error) {
        setToast({
          message: 'Company table loaded. Run the latest business_profiles.sql to enable billing, industry, and custom label fields.',
          type: 'error',
        });
      }
    }

    if (result.error) {
      setToast({ message: `Company setup table is not ready yet: ${result.error.message}`, type: 'error' });
      setAccounts([]);
    } else {
      const normalizedAccounts = ((result.data ?? []) as Partial<AccountRow>[]).map(withBillingDefaults);
      setAccounts(normalizedAccounts);
      setBillingForms(Object.fromEntries(normalizedAccounts.map(account => [
        account.id,
        billingFormFromAccount(account),
      ])) as Record<string, BillingForm>);
      setCustomizationForms(Object.fromEntries(normalizedAccounts.map(account => [
        account.id,
        {
          industry: account.industry,
          label_overrides: account.label_overrides,
        },
      ])) as Record<string, { industry: Industry; label_overrides: Partial<Record<ModuleKey, string>> }>);
    }
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    if (!authLoading && isSuperAdmin) fetchAccounts();
    if (!authLoading && !isSuperAdmin) setLoading(false);
  }, [authLoading, fetchAccounts, isSuperAdmin]);

  const updateForm = (key: keyof CompanyForm, value: string | Industry) => {
    if (key === 'slug') slugEdited.current = true;
    setForm(prev => ({
      ...prev,
      [key]: value,
      slug: key === 'slug' ? value : key === 'name' && !slugEdited.current ? slugify(value) : prev.slug,
    }));
  };

  const toggleModule = (key: ModuleKey) => {
    setSelectedModules(prev => prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]);
  };

  const createCompany = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);

    const cleanSlug = slugify(form.slug);
    if (!form.name.trim() || !cleanSlug) {
      setToast({ message: 'Company name and slug are required.', type: 'error' });
      setSaving(false);
      return;
    }

    const { data: duplicate, error: slugError } = await supabase
      .from('accounts')
      .select('id')
      .eq('slug', cleanSlug)
      .maybeSingle();

    if (slugError || duplicate) {
      setToast({ message: duplicate ? 'That platform slug is already in use. Choose a different slug.' : 'Could not verify slug availability. Please try again.', type: 'error' });
      setSaving(false);
      return;
    }

    const { data: account, error: accountError } = await supabase
      .from('accounts')
      .insert({
        name: form.name.trim(),
        slug: cleanSlug,
        industry: form.industry,
        owner_contact_name: form.owner_contact_name.trim() || null,
        owner_contact_email: form.owner_contact_email.trim() || null,
      })
      .select('id')
      .single();

    if (accountError || !account) {
      setToast({ message: accountError?.code === '23505' ? 'That platform slug is already in use. Choose a different slug.' : accountError?.message ?? 'Company could not be created.', type: 'error' });
      setSaving(false);
      return;
    }

    const moduleRows = APP_MODULES.map(module => ({
      account_id: account.id,
      module_key: module.key,
      enabled: selectedSet.has(module.key),
    }));

    const [{ error: profileError }, { error: modulesError }] = await Promise.all([
      supabase.from('business_profiles').insert({
        account_id: account.id,
        business_name: form.name.trim(),
        legal_name: form.name.trim(),
        contact_email: form.owner_contact_email.trim() || null,
        contact_phone: form.contact_phone.trim() || null,
        brand_tagline: form.brand_tagline.trim() || (form.industry === 'beauty' ? 'Appointments, clients, and checkout in one workspace' : 'Operations built for service teams'),
        proposal_footer: `Thank you,\n${form.name.trim()}`,
      }),
      supabase.from('account_modules').upsert(moduleRows, { onConflict: 'account_id,module_key' }),
    ]);

    if (profileError || modulesError) {
      setToast({ message: profileError?.message ?? modulesError?.message ?? 'Company was created, but setup was incomplete.', type: 'error' });
    } else {
      setToast({ message: `${form.name} was created with ${selectedModules.length} enabled modules.`, type: 'success' });
      slugEdited.current = false;
      setForm(initialForm);
      setSelectedModules(['meal_prep', 'pos', 'inventory', 'contacts']);
      fetchAccounts();
      refreshAccounts();
    }

    setSaving(false);
  };

  const deleteAccount = async (account: AccountRow) => {
    const confirmed = window.confirm(`Delete ${account.name}? This permanently removes the company and its company-scoped setup data.`);
    if (!confirmed) return;

    setDeletingAccount(prev => ({ ...prev, [account.id]: true }));
    try {
      const res = await fetch(`/api/platform/companies/${account.id}`, {
        method: 'DELETE',
      });
      const body = await res.json();

      if (!res.ok) {
        setToast({ message: body.error ?? 'Company could not be deleted.', type: 'error' });
        return;
      }

      setAccounts(prev => prev.filter(item => item.id !== account.id));
      setToast({ message: `${account.name} was deleted.`, type: 'success' });
      refreshAccounts();
    } catch {
      setToast({ message: 'Company could not be deleted.', type: 'error' });
    } finally {
      setDeletingAccount(prev => ({ ...prev, [account.id]: false }));
    }
  };

  const openWorkspace = (account: AccountRow) => {
    setSelectedAccountId(account.id);
    router.push('/dashboard');
  };

  const toggleExistingModule = async (account: AccountRow, key: ModuleKey) => {
    const current = account.account_modules?.find(row => row.module_key === key)?.enabled ?? false;
    const { error } = await supabase
      .from('account_modules')
      .upsert({
        account_id: account.id,
        module_key: key,
        enabled: !current,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'account_id,module_key' });

    if (error) {
      setToast({ message: error.message, type: 'error' });
      return;
    }

    setAccounts(prev => prev.map(item => {
      if (item.id !== account.id) return item;
      const existing = item.account_modules ?? [];
      const found = existing.some(row => row.module_key === key);
      return {
        ...item,
        account_modules: found
          ? existing.map(row => row.module_key === key ? { ...row, enabled: !current } : row)
          : [...existing, { module_key: key, enabled: !current }],
      };
    }));
  };

  const updateOwnerInvite = (accountId: string, key: 'full_name' | 'email', value: string) => {
    setOwnerInviteForms(prev => ({
      ...prev,
      [accountId]: {
        full_name: prev[accountId]?.full_name ?? '',
        email: prev[accountId]?.email ?? '',
        [key]: value,
      },
    }));
  };

  const updateBillingForm = (account: AccountRow, key: keyof BillingForm, value: string) => {
    setBillingForms(prev => ({
      ...prev,
      [account.id]: {
        billing_provider: prev[account.id]?.billing_provider ?? account.billing_provider ?? 'stripe',
        billing_status: prev[account.id]?.billing_status ?? account.billing_status ?? 'manual',
        plan_name: prev[account.id]?.plan_name ?? account.plan_name ?? '',
        stripe_customer_id: prev[account.id]?.stripe_customer_id ?? account.stripe_customer_id ?? '',
        stripe_subscription_id: prev[account.id]?.stripe_subscription_id ?? account.stripe_subscription_id ?? '',
        stripe_payment_link: prev[account.id]?.stripe_payment_link ?? account.stripe_payment_link ?? '',
        square_location_id: prev[account.id]?.square_location_id ?? account.square_location_id ?? '',
        paypal_merchant_id: prev[account.id]?.paypal_merchant_id ?? account.paypal_merchant_id ?? '',
        [key]: value,
      },
    }));
  };

  const updateCustomizationIndustry = (account: AccountRow, industry: Industry) => {
    setCustomizationForms(prev => ({
      ...prev,
      [account.id]: {
        industry,
        label_overrides: prev[account.id]?.label_overrides ?? account.label_overrides ?? {},
      },
    }));
  };

  const updateLabelOverride = (account: AccountRow, key: ModuleKey, value: string) => {
    setCustomizationForms(prev => ({
      ...prev,
      [account.id]: {
        industry: prev[account.id]?.industry ?? account.industry ?? 'food_service',
        label_overrides: {
          ...(prev[account.id]?.label_overrides ?? account.label_overrides ?? {}),
          [key]: value,
        },
      },
    }));
  };

  const saveCustomization = async (account: AccountRow) => {
    const customization = customizationForms[account.id] ?? {
      industry: account.industry,
      label_overrides: account.label_overrides,
    };
    const cleanedOverrides = Object.fromEntries(
      Object.entries(customization.label_overrides ?? {})
        .map(([key, value]) => [key, String(value ?? '').trim()])
        .filter(([, value]) => value.length > 0)
    ) as Partial<Record<ModuleKey, string>>;

    setSavingCustomization(prev => ({ ...prev, [account.id]: true }));
    const payload = {
      industry: customization.industry,
      label_overrides: cleanedOverrides,
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('accounts').update(payload).eq('id', account.id);
    setSavingCustomization(prev => ({ ...prev, [account.id]: false }));

    if (error) {
      setToast({ message: error.message, type: 'error' });
      return;
    }

    setAccounts(prev => prev.map(item => item.id === account.id ? { ...item, ...payload } : item));
    setCustomizationForms(prev => ({
      ...prev,
      [account.id]: {
        industry: payload.industry,
        label_overrides: cleanedOverrides,
      },
    }));
    setToast({ message: 'Company customization saved.', type: 'success' });
  };

  const saveBilling = async (account: AccountRow) => {
    const billing = billingForms[account.id];
    if (!billing) return;

    setSavingBilling(prev => ({ ...prev, [account.id]: true }));
    const payload = {
      billing_provider: billing.billing_provider,
      billing_status: billing.billing_status,
      plan_name: billing.plan_name?.trim() || null,
      stripe_customer_id: billing.stripe_customer_id?.trim() || null,
      stripe_subscription_id: billing.stripe_subscription_id?.trim() || null,
      stripe_payment_link: billing.stripe_payment_link?.trim() || null,
      square_location_id: billing.square_location_id?.trim() || null,
      paypal_merchant_id: billing.paypal_merchant_id?.trim() || null,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase.from('accounts').update(payload).eq('id', account.id);
    setSavingBilling(prev => ({ ...prev, [account.id]: false }));

    if (error) {
      setToast({ message: error.message, type: 'error' });
      return;
    }

    setAccounts(prev => prev.map(item => item.id === account.id ? { ...item, ...payload } as AccountRow : item));
    setToast({ message: 'Billing settings saved.', type: 'success' });
  };

  const inviteOwner = async (account: AccountRow) => {
    const invite = ownerInviteForms[account.id] ?? {
      full_name: account.owner_contact_name ?? '',
      email: account.owner_contact_email ?? '',
    };

    if (!invite.full_name.trim() || !invite.email.trim()) {
      setToast({ message: 'Owner name and email are required.', type: 'error' });
      return;
    }

    setInvitingOwner(prev => ({ ...prev, [account.id]: true }));
    try {
      const res = await fetch(`/api/platform/companies/${account.id}/owner-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: invite.full_name,
          email: invite.email,
        }),
      });
      const body = await res.json();

      if (!res.ok) {
        setToast({ message: body.error ?? 'Owner invite failed.', type: 'error' });
        return;
      }

      setAccounts(prev => prev.map(item => item.id === account.id
        ? { ...item, owner_contact_name: invite.full_name, owner_contact_email: invite.email }
        : item
      ));
      setOwnerInviteForms(prev => ({ ...prev, [account.id]: { full_name: '', email: '' } }));
      setToast({ message: `Owner invite sent to ${invite.email}.`, type: 'success' });
    } catch {
      setToast({ message: 'Owner invite failed.', type: 'error' });
    } finally {
      setInvitingOwner(prev => ({ ...prev, [account.id]: false }));
    }
  };

  if (!authLoading && !isSuperAdmin) {
    return (
      <div>
        <PageHeader title="Companies" description="Platform company onboarding and module access." />
        <div className="rounded-xl border border-line bg-smoke p-8 text-sm text-mist">
          Only super admins can manage company onboarding.
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Companies"
        description="Create companies, store onboarding details, and control which app modules they can access."
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[420px_minmax(0,1fr)]">
        <form onSubmit={createCompany} className="rounded-xl border border-line bg-smoke p-5">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-ember/30 bg-ember/15">
              <Plus className="h-5 w-5 text-ember" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-cream">New Company</h2>
              <p className="text-xs text-mist/60">Start the account and enable paid modules.</p>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <label className={labelClass} htmlFor="company_name">Company name *</label>
              <input id="company_name" className={inputClass} value={form.name} onChange={event => updateForm('name', event.target.value)} placeholder="Acme Catering" />
            </div>
            <div>
              <label className={labelClass} htmlFor="company_slug">Platform slug *</label>
              <input id="company_slug" className={inputClass} value={form.slug} onChange={event => updateForm('slug', event.target.value)} onBlur={() => setForm(prev => ({ ...prev, slug: slugify(prev.slug) }))} maxLength={60} required placeholder="acme-catering" />
            </div>
            <div>
              <label className={labelClass} htmlFor="company_industry">Industry</label>
              <select
                id="company_industry"
                className={inputClass}
                value={form.industry}
                onChange={event => updateForm('industry', event.target.value as Industry)}
              >
                <option value="food_service">Food service</option>
                <option value="beauty">Beauty</option>
                <option value="general_service">General service</option>
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="owner_contact_name">Owner contact name</label>
              <input id="owner_contact_name" className={inputClass} value={form.owner_contact_name} onChange={event => updateForm('owner_contact_name', event.target.value)} placeholder="Jordan Smith" />
            </div>
            <div>
              <label className={labelClass} htmlFor="owner_contact_email">Owner contact email</label>
              <input id="owner_contact_email" type="email" className={inputClass} value={form.owner_contact_email} onChange={event => updateForm('owner_contact_email', event.target.value)} placeholder="owner@example.com" />
            </div>
            <div>
              <label className={labelClass} htmlFor="contact_phone">Business phone</label>
              <input id="contact_phone" className={inputClass} value={form.contact_phone} onChange={event => updateForm('contact_phone', event.target.value)} placeholder="(555) 555-0199" />
            </div>
            <div>
              <label className={labelClass} htmlFor="brand_tagline">Tagline</label>
              <input id="brand_tagline" className={inputClass} value={form.brand_tagline} onChange={event => updateForm('brand_tagline', event.target.value)} placeholder="Operations built for food service teams" />
            </div>
          </div>

          <div className="mt-5 border-t border-line pt-5">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-mist/50">Enabled modules</p>
            <div className="grid grid-cols-1 gap-2">
              {APP_MODULES.map(module => (
                <label key={module.key} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-coal p-3 hover:border-ember/40">
                  <input
                    type="checkbox"
                    checked={selectedSet.has(module.key)}
                    onChange={() => toggleModule(module.key)}
                    className="mt-1 h-4 w-4 accent-ember"
                  />
                  <span>
                    <span className="block text-sm font-medium text-cream">{module.label}</span>
                    <span className="block text-xs leading-5 text-mist/60">{module.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-ember px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-ember-dark disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Create Company
          </button>
        </form>

        <section className="rounded-xl border border-line bg-smoke">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-cream">Company Access</h2>
              <p className="mt-1 text-xs text-mist/60">Turn modules on or off as customers subscribe, cancel, or upgrade.</p>
            </div>
            {loading && <Loader2 className="h-4 w-4 animate-spin text-ember" />}
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-ember" />
            </div>
          ) : accounts.length === 0 ? (
            <div className="p-8 text-sm text-mist/70">
              No companies yet. Create the first company to begin onboarding.
            </div>
          ) : (
            <div className="divide-y divide-line">
              {accounts.map(account => {
                const profile = account.business_profiles?.[0];
                const ownerInvite = ownerInviteForms[account.id] ?? {
                  full_name: account.owner_contact_name ?? '',
                  email: account.owner_contact_email ?? '',
                };
                const billing = billingForms[account.id] ?? {
                  billing_provider: account.billing_provider ?? 'stripe',
                  billing_status: account.billing_status ?? 'manual',
                  plan_name: account.plan_name ?? '',
                  stripe_customer_id: account.stripe_customer_id ?? '',
                  stripe_subscription_id: account.stripe_subscription_id ?? '',
                  stripe_payment_link: account.stripe_payment_link ?? '',
                  square_location_id: account.square_location_id ?? '',
                  paypal_merchant_id: account.paypal_merchant_id ?? '',
                };
                const customization = customizationForms[account.id] ?? {
                  industry: account.industry,
                  label_overrides: account.label_overrides ?? {},
                };
                const previewLabels = labelsForIndustry(customization.industry, customization.label_overrides);
                const billingNotice = billingNoticeFor(billing);
                return (
                  <div key={account.id} className="p-5">
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Building2 className="h-4 w-4 text-ember" />
                          <h3 className="text-sm font-semibold text-cream">{account.name}</h3>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${account.is_active ? 'border-green-800 bg-green-900/30 text-green-400' : 'border-red-800 bg-red-900/30 text-red-400'}`}>
                            {account.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-mist/60">/{account.slug}</p>
                        <p className="mt-2 max-w-2xl text-xs leading-5 text-mist/70">
                          {profile?.brand_tagline || 'No tagline saved yet.'}
                        </p>
                        <p className="mt-2 text-xs text-mist/50">
                          Owner contact: {account.owner_contact_name || 'Not set'} {account.owner_contact_email ? `- ${account.owner_contact_email}` : ''}
                        </p>
                        <p className="mt-2 text-xs text-mist/50">
                          Enabled: {moduleSummary(account.account_modules)}
                        </p>
                        <p className="mt-2 text-xs text-mist/50">
                          Industry: {account.industry.replace('_', ' ')}
                        </p>
                        <div className="mt-3 rounded-lg border border-line bg-coal px-3 py-2">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-mist/50">Website contact intake</p>
                          <p className="mt-1 break-all font-mono text-[11px] text-mist/70">POST /api/contact-leads with accountSlug: {account.slug}</p>
                        </div>
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
                        <button
                          onClick={() => deleteAccount(account)}
                          disabled={deletingAccount[account.id]}
                          className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-900/70 px-3 py-2 text-xs font-medium text-red-300 transition-colors hover:bg-red-950/40 hover:text-red-200 disabled:opacity-60"
                        >
                          {deletingAccount[account.id] ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          Delete
                        </button>
                        <button
                          onClick={() => openWorkspace(account)}
                          className="inline-flex items-center justify-center gap-2 rounded-lg bg-ember px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-ember-dark"
                        >
                          <Building2 className="h-3.5 w-3.5" />
                          Open Workspace
                        </button>
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
                      {APP_MODULES.map(module => {
                        const enabled = account.account_modules?.find(row => row.module_key === module.key)?.enabled ?? false;
                        return (
                          <button
                            key={module.key}
                            onClick={() => toggleExistingModule(account, module.key)}
                            className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                              enabled
                                ? 'border-ember/50 bg-ember/10 text-cream'
                                : 'border-line bg-coal text-mist/60 hover:border-ember/40'
                            }`}
                          >
                            <span>{module.label}</span>
                            {enabled && <CheckCircle2 className="h-3.5 w-3.5 text-ember" />}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-4 rounded-lg border border-line bg-coal p-4">
                      <div className="mb-3 flex items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 text-ember" />
                        <p className="text-xs font-semibold uppercase tracking-wider text-mist/60">Company Customization</p>
                      </div>
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                        <div>
                          <label className={labelClass} htmlFor={`industry-${account.id}`}>Industry</label>
                          <select
                            id={`industry-${account.id}`}
                            className={inputClass}
                            value={customization.industry}
                            onChange={event => updateCustomizationIndustry(account, event.target.value as Industry)}
                          >
                            <option value="food_service">Food service</option>
                            <option value="beauty">Beauty</option>
                            <option value="general_service">General service</option>
                          </select>
                        </div>
                        {(['contacts', 'bookings', 'proposals', 'inventory', 'receipts', 'permits', 'pos'] as ModuleKey[]).map(moduleKey => (
                          <div key={moduleKey}>
                            <label className={labelClass} htmlFor={`${moduleKey}-${account.id}`}>
                              {APP_MODULES.find(module => module.key === moduleKey)?.label ?? moduleKey} label
                            </label>
                            <input
                              id={`${moduleKey}-${account.id}`}
                              className={inputClass}
                              value={customization.label_overrides?.[moduleKey] ?? ''}
                              onChange={event => updateLabelOverride(account, moduleKey, event.target.value)}
                              placeholder={previewLabels[moduleKey]}
                            />
                          </div>
                        ))}
                        <div className="flex items-end lg:col-span-3">
                          <button
                            type="button"
                            onClick={() => saveCustomization(account)}
                            disabled={savingCustomization[account.id]}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-line px-4 py-2.5 text-sm font-semibold text-mist transition-colors hover:bg-hover hover:text-cream disabled:opacity-60 lg:w-auto"
                          >
                            {savingCustomization[account.id] ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                            Save Customization
                          </button>
                        </div>
                      </div>
                      <p className="mt-3 text-xs leading-5 text-mist/60">
                        Blank labels use the industry default. Custom labels change navigation wording for this company without changing the app code.
                      </p>
                    </div>

                    <div className="mt-4 rounded-lg border border-line bg-coal p-4">
                      <div className="mb-3 flex items-center gap-2">
                        <CreditCard className="h-4 w-4 text-ember" />
                        <p className="text-xs font-semibold uppercase tracking-wider text-mist/60">Billing</p>
                      </div>
                      {billingNotice && (
                        <div className={`mb-4 rounded-lg border px-3 py-2.5 text-xs leading-5 ${
                          billingNotice.tone === 'urgent'
                            ? 'border-red-800/70 bg-red-950/30 text-red-200'
                            : 'border-amber-800/70 bg-amber-950/30 text-amber-200'
                        }`}>
                          <div className="flex items-start gap-2">
                            {billingNotice.tone === 'urgent' ? (
                              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                            ) : (
                              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                            )}
                            <div>
                              <p className="font-semibold">{billingNotice.title}</p>
                              <p className="mt-0.5">{billingNotice.message}</p>
                              {billing.stripe_payment_link && (
                                <a href={billing.stripe_payment_link} target="_blank" rel="noreferrer" className="mt-1 inline-flex font-semibold underline underline-offset-2">
                                  Open payment link
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                        <div>
                          <label className={labelClass} htmlFor={`billing-provider-${account.id}`}>Provider</label>
                          <select
                            id={`billing-provider-${account.id}`}
                            className={inputClass}
                            value={billing.billing_provider}
                            onChange={event => updateBillingForm(account, 'billing_provider', event.target.value)}
                          >
                            <option value="stripe">Stripe</option>
                            <option value="square">Square</option>
                            <option value="paypal">PayPal</option>
                            <option value="manual">Manual</option>
                          </select>
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`billing-status-${account.id}`}>Billing status</label>
                          <select
                            id={`billing-status-${account.id}`}
                            className={inputClass}
                            value={billing.billing_status}
                            onChange={event => updateBillingForm(account, 'billing_status', event.target.value)}
                          >
                            <option value="manual">Manual</option>
                            <option value="trialing">Trialing</option>
                            <option value="active">Active</option>
                            <option value="past_due">Past due</option>
                            <option value="canceled">Canceled</option>
                          </select>
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`plan-name-${account.id}`}>Plan name</label>
                          <input
                            id={`plan-name-${account.id}`}
                            className={inputClass}
                            value={billing.plan_name ?? ''}
                            onChange={event => updateBillingForm(account, 'plan_name', event.target.value)}
                            placeholder="POS + Inventory"
                          />
                        </div>
                        <div className="lg:col-span-3">
                          <label className={labelClass} htmlFor={`stripe-payment-link-${account.id}`}>Stripe payment/subscription link</label>
                          <input
                            id={`stripe-payment-link-${account.id}`}
                            className={inputClass}
                            value={billing.stripe_payment_link ?? ''}
                            onChange={event => updateBillingForm(account, 'stripe_payment_link', event.target.value)}
                            placeholder="https://buy.stripe.com/..."
                          />
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`stripe-customer-${account.id}`}>Stripe customer ID</label>
                          <input
                            id={`stripe-customer-${account.id}`}
                            className={inputClass}
                            value={billing.stripe_customer_id ?? ''}
                            onChange={event => updateBillingForm(account, 'stripe_customer_id', event.target.value)}
                            placeholder="cus_..."
                          />
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`stripe-subscription-${account.id}`}>Stripe subscription ID</label>
                          <input
                            id={`stripe-subscription-${account.id}`}
                            className={inputClass}
                            value={billing.stripe_subscription_id ?? ''}
                            onChange={event => updateBillingForm(account, 'stripe_subscription_id', event.target.value)}
                            placeholder="sub_..."
                          />
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`square-location-${account.id}`}>Square location ID</label>
                          <input
                            id={`square-location-${account.id}`}
                            className={inputClass}
                            value={billing.square_location_id ?? ''}
                            onChange={event => updateBillingForm(account, 'square_location_id', event.target.value)}
                            placeholder="Optional"
                          />
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`paypal-merchant-${account.id}`}>PayPal merchant ID</label>
                          <input
                            id={`paypal-merchant-${account.id}`}
                            className={inputClass}
                            value={billing.paypal_merchant_id ?? ''}
                            onChange={event => updateBillingForm(account, 'paypal_merchant_id', event.target.value)}
                            placeholder="Optional"
                          />
                        </div>
                        <div className="flex items-end lg:col-span-2">
                          <button
                            type="button"
                            onClick={() => saveBilling(account)}
                            disabled={savingBilling[account.id]}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-line px-4 py-2.5 text-sm font-semibold text-mist transition-colors hover:bg-hover hover:text-cream disabled:opacity-60 lg:w-auto"
                          >
                            {savingBilling[account.id] ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                            Save Billing
                          </button>
                        </div>
                      </div>
                      <p className="mt-3 text-xs leading-5 text-mist/60">
                        Use Stripe for platform subscriptions today. Square and PayPal fields are ready for future optional processor integrations.
                      </p>
                    </div>

                    <div className="mt-4 rounded-lg border border-line bg-coal p-4">
                      <div className="mb-3 flex items-center gap-2">
                        <Mail className="h-4 w-4 text-ember" />
                        <p className="text-xs font-semibold uppercase tracking-wider text-mist/60">Company Owner Invite</p>
                      </div>
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr_auto]">
                        <div>
                          <label className={labelClass} htmlFor={`owner-name-${account.id}`}>Owner name</label>
                          <input
                            id={`owner-name-${account.id}`}
                            className={inputClass}
                            value={ownerInvite.full_name}
                            onChange={event => updateOwnerInvite(account.id, 'full_name', event.target.value)}
                            placeholder="Owner full name"
                          />
                        </div>
                        <div>
                          <label className={labelClass} htmlFor={`owner-email-${account.id}`}>Owner email</label>
                          <input
                            id={`owner-email-${account.id}`}
                            type="email"
                            className={inputClass}
                            value={ownerInvite.email}
                            onChange={event => updateOwnerInvite(account.id, 'email', event.target.value)}
                            placeholder="owner@example.com"
                          />
                        </div>
                        <div className="flex items-end">
                          <button
                            onClick={() => inviteOwner(account)}
                            disabled={invitingOwner[account.id]}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-ember px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-ember-dark disabled:opacity-60 lg:w-auto"
                          >
                            {invitingOwner[account.id] ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                            Invite Owner
                          </button>
                        </div>
                      </div>
                      <p className="mt-3 text-xs leading-5 text-mist/60">
                        The invite creates an owner profile tied to this company account. That owner can then invite managers and staff for their own business.
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
    </div>
  );
}
