'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createClientComponentClient } from '@supabase/auth-helpers-nextjs';
import { ContactRound, Loader2, Mail, Phone, RefreshCw } from 'lucide-react';
import { ModuleGate } from '@/components/ModuleGate';
import { PageHeader } from '@/components/page-header';
import { Toast } from '@/components/ui/toast';
import { useEnabledModules } from '@/lib/modules';
import { useAccountScope } from '@/lib/account-scope';
import { useUser } from '@/lib/auth-context';

type LeadStatus = 'new' | 'contacted' | 'quoted' | 'booked' | 'closed' | 'spam';
type LeadView = 'active' | 'addressed' | 'spam' | 'all';

type ContactLead = {
  id: string;
  source: string | null;
  status: LeadStatus;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  service_interest: string | null;
  message: string | null;
  consent_to_contact: boolean;
  created_at: string;
  screening: { reasons?: string[] } | null;
  // Realtime INSERT delivers the raw row shape rather than the selected alias.
  metadata?: { spam_shield?: { reasons?: string[] } };
};

const statusOptions: LeadStatus[] = ['new', 'contacted', 'quoted', 'booked', 'closed', 'spam'];
const activeStatuses: LeadStatus[] = ['new', 'contacted', 'quoted'];
const addressedStatuses: LeadStatus[] = ['booked', 'closed'];
const leadViews: { value: LeadView; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'addressed', label: 'Addressed' },
  { value: 'spam', label: 'Spam' },
  { value: 'all', label: 'All' },
];
const reasonLabels: Record<string, string> = {
  unsolicited_sales_pitch: 'Possible unsolicited sales or marketing pitch',
  unrelated_promotion: 'Possible unrelated advertisement or promotion',
  suspicious_message: 'Unusual message content',
  invalid_catering_selection: 'Invalid catering form selection',
  repeat_spam_campaign: 'Matches a previously quarantined message',
};
function screeningReasons(lead: ContactLead): string[] {
  const reasons = lead.screening?.reasons ?? lead.metadata?.spam_shield?.reasons;
  return Array.isArray(reasons) ? reasons.filter(reason => typeof reason === 'string' && Object.prototype.hasOwnProperty.call(reasonLabels, reason)) : [];
}

const inputClass = 'rounded-lg bg-coal border border-line px-3 py-2 text-sm text-cream focus:border-ember focus:outline-none focus:ring-1 focus:ring-ember transition-colors';

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

export default function ContactsPage() {
  const supabase = useMemo(() => createClientComponentClient(), []);
  const { labelFor } = useEnabledModules();
  const { isSuperAdmin } = useUser();
  const { selectedAccount, selectedAccountId } = useAccountScope();
  const [leads, setLeads] = useState<ContactLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [leadView, setLeadView] = useState<LeadView>('active');
  const [savingStatus, setSavingStatus] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const fetchLeads = useCallback(async () => {
    setLoading(true);
    let query = supabase
      .from('contact_leads')
      .select('id, source, status, contact_name, email, phone, company_name, service_interest, message, consent_to_contact, created_at, screening:metadata->spam_shield')
      .order('created_at', { ascending: false });

    if (isSuperAdmin && selectedAccountId) {
      query = query.eq('account_id', selectedAccountId);
    }

    const { data, error } = await query;

    if (error) {
      setToast({ message: error.message, type: 'error' });
      setLeads([]);
    } else {
      setLeads((data ?? []) as ContactLead[]);
    }
    setLoading(false);
  }, [isSuperAdmin, selectedAccountId, supabase]);

  useEffect(() => {
    fetchLeads();
  }, [fetchLeads]);

  useEffect(() => {
    if (!selectedAccountId) return;
    const channel = supabase
      .channel(`lead-notifications-${selectedAccountId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'contact_leads',
        filter: `account_id=eq.${selectedAccountId}`,
      }, payload => {
        const lead = payload.new as ContactLead;
        setLeads(previous => previous.some(item => item.id === lead.id) ? previous : [lead, ...previous]);
        if (lead.status !== 'spam') {
          setToast({ message: `New lead received: ${lead.contact_name || lead.email || 'Website inquiry'}`, type: 'success' });
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [selectedAccountId, supabase]);

  const filteredLeads = useMemo(() => {
    if (leadView === 'active') return leads.filter(lead => activeStatuses.includes(lead.status));
    if (leadView === 'addressed') return leads.filter(lead => addressedStatuses.includes(lead.status));
    if (leadView === 'spam') return leads.filter(lead => lead.status === 'spam');
    return leads;
  }, [leads, leadView]);

  const viewCounts = useMemo<Record<LeadView, number>>(() => ({
    active: leads.filter(lead => activeStatuses.includes(lead.status)).length,
    addressed: leads.filter(lead => addressedStatuses.includes(lead.status)).length,
    spam: leads.filter(lead => lead.status === 'spam').length,
    all: leads.length,
  }), [leads]);

  const updateStatus = async (lead: ContactLead, status: LeadStatus) => {
    setSavingStatus(prev => ({ ...prev, [lead.id]: true }));
    const { data, error } = await supabase
      .from('contact_leads')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', lead.id)
      .select('id')
      .maybeSingle();
    setSavingStatus(prev => ({ ...prev, [lead.id]: false }));

    if (error || !data) {
      setToast({ message: error?.message || 'Unable to update this lead. Check your access and refresh.', type: 'error' });
      return;
    }

    setLeads(prev => prev.map(item => item.id === lead.id ? { ...item, status } : item));
    if (status === 'booked' || status === 'closed') {
      setToast({ message: `${lead.contact_name || 'Lead'} moved to Addressed.`, type: 'success' });
    } else if (status === 'spam') {
      setToast({ message: `${lead.contact_name || 'Lead'} moved to Spam.`, type: 'success' });
    } else if (lead.status === 'spam' && status === 'new') {
      setToast({ message: `${lead.contact_name || 'Lead'} restored to Active.`, type: 'success' });
    }
  };

  return (
    <ModuleGate moduleKey="contacts">
      <div>
        <PageHeader
          title={labelFor('contacts')}
          description={selectedAccount
            ? `Review website inquiries, client contacts, and lead follow-up status for ${selectedAccount.name}.`
            : 'Review website inquiries, client contacts, and lead follow-up status.'
          }
        />

        <section className="rounded-xl border border-line bg-smoke">
          <div className="flex flex-col gap-3 border-b border-line px-5 py-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-ember/30 bg-ember/15">
                <ContactRound className="h-5 w-5 text-ember" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-cream">Lead Inbox</h2>
                <p className="text-xs text-mist/60">{filteredLeads.length} visible of {leads.length} total contacts</p>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={fetchLeads}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium text-mist transition-colors hover:bg-hover hover:text-cream"
              >
                <RefreshCw className="h-4 w-4" />
                Refresh
              </button>
            </div>
          </div>

          <div className="flex gap-1 overflow-x-auto border-b border-line px-4 pt-3" role="tablist" aria-label="Lead views">
            {leadViews.map(view => {
              const selected = leadView === view.value;
              return (
                <button
                  key={view.value}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setLeadView(view.value)}
                  className={`mb-[-1px] inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${selected
                    ? 'border-ember text-cream'
                    : 'border-transparent text-mist/60 hover:text-mist'
                  }`}
                >
                  {view.label}
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${selected ? 'bg-ember/20 text-ember' : 'bg-coal text-mist/50'}`}>
                    {viewCounts[view.value]}
                  </span>
                </button>
              );
            })}
          </div>

          {loading ? (
            <div className="flex min-h-[280px] items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-ember" />
            </div>
          ) : filteredLeads.length === 0 ? (
            <div className="px-5 py-12 text-sm text-mist/70">
              No contacts match this view yet. Website forms can post leads to /api/contact-leads with this company account slug.
            </div>
          ) : (
            <div className="divide-y divide-line">
              {filteredLeads.map(lead => (
                <article key={lead.id} className="p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-cream">{lead.contact_name || 'Unnamed contact'}</h3>
                        <span className="rounded-full border border-line bg-coal px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-mist/60">
                          {lead.source || 'website'}
                        </span>
                        <span className="rounded-full border border-ember/30 bg-ember/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ember">
                          {lead.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-mist/50">{formatDate(lead.created_at)}</p>
                      {(lead.company_name || lead.service_interest) && (
                        <p className="mt-2 text-sm text-mist">
                          {[lead.company_name, lead.service_interest].filter(Boolean).join(' - ')}
                        </p>
                      )}
                      {lead.status === 'spam' && screeningReasons(lead).length > 0 && (
                        <div className="mt-3 rounded-lg border border-line bg-coal px-3 py-2 text-xs text-mist">
                          <p className="font-semibold text-cream">Smart Spam Shield • Held for review</p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            {screeningReasons(lead).map(reason => <li key={reason}>{reasonLabels[reason]}</li>)}
                          </ul>
                        </div>
                      )}
                      {lead.message && (
                        <p className="mt-3 max-w-3xl whitespace-pre-line text-sm leading-6 text-mist/75">{lead.message}</p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2 text-xs text-mist/70">
                        {lead.email && (
                          <a className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-coal px-2.5 py-1.5 hover:text-cream" href={`mailto:${lead.email}`}>
                            <Mail className="h-3.5 w-3.5" />
                            {lead.email}
                          </a>
                        )}
                        {lead.phone && (
                          <a className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-coal px-2.5 py-1.5 hover:text-cream" href={`tel:${lead.phone}`}>
                            <Phone className="h-3.5 w-3.5" />
                            {lead.phone}
                          </a>
                        )}
                      </div>
                    </div>
                    <div className="w-full lg:w-44">
                      <label className="mb-1.5 block text-xs font-medium text-mist" htmlFor={`status-${lead.id}`}>Follow-up status</label>
                      <select
                        id={`status-${lead.id}`}
                        className={`${inputClass} w-full`}
                        value={lead.status}
                        disabled={savingStatus[lead.id]}
                        onChange={event => updateStatus(lead, event.target.value as LeadStatus)}
                      >
                        {statusOptions.map(status => (
                          <option key={status} value={status}>{status}</option>
                        ))}
                      </select>
                      {lead.status === 'spam' && (
                        <button type="button" disabled={savingStatus[lead.id]} onClick={() => updateStatus(lead, 'new')}
                          className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-xs font-medium text-cream hover:bg-hover disabled:opacity-50">
                          Not spam — restore
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
      </div>
    </ModuleGate>
  );
}
