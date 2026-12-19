import { Resend } from 'resend';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { classifyLead, SPAM_SHIELD_VERSION } from '@/lib/lead-screening';
import { supabaseAdmin } from '@/lib/supabase-admin';

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const IP_RATE_LIMIT_MAX = 5;
const EMAIL_RATE_LIMIT_MAX = 5;
const MAX_REQUEST_BYTES = 128 * 1024;
const MAX_BATCH_SIZE = 20;
const CAMPAIGN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 30 * 60 * 1000;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(body, status = 200) {
  return Response.json(body, { status, headers: corsHeaders });
}

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function firstClean(...values) {
  for (const value of values) {
    const cleaned = clean(value);
    if (cleaned) return cleaned;
  }
  return '';
}

function cleanList(value) {
  if (Array.isArray(value)) {
    return value.map(item => clean(item)).filter(Boolean).join(', ');
  }

  return clean(value);
}

function isEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function asBoolean(value) {
  if (typeof value === 'boolean') return value;
  return ['true', '1', 'yes', 'on'].includes(clean(value).toLowerCase());
}

function getClientIp(req) {
  // Only trust the host platform's client address. Do not trust caller-supplied
  // forwarded headers on local/self-hosted deployments.
  if (process.env.VERCEL !== '1') return null;
  const value = clean(req.headers.get('x-vercel-forwarded-for'));
  return isIP(value) ? value : null;
}

function hashClientIp(req) {
  const ip = getClientIp(req);
  if (!ip) return null;
  const salt = process.env.LEAD_SPAM_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY;
  return salt ? createHash('sha256').update(`${salt}:${ip}`).digest('hex') : null;
}

function constantTimeMatch(actual, expected) {
  const actualBuffer = Buffer.from(clean(actual));
  const expectedBuffer = Buffer.from(clean(expected));
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function trustedWebhook(req) {
  const expected = clean(process.env.LEAD_WEBHOOK_SECRET);
  return Boolean(expected && constantTimeMatch(req.headers.get('x-gizops-lead-secret'), expected));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasHoneypot(body) {
  const data = getFormIoData(body);
  return [body, data].some(obj => ['fax_number', 'faxNumber', '_gotcha']
    .some(key => obj[key] != null && String(obj[key]).trim()));
}

async function verifyTurnstile(body, accountSlug, req, trusted) {
  // Explicit per-tenant rollout: signed server webhooks and other tenants will
  // keep working until their actual integrations are migrated.
  const config = clean(process.env.LEAD_TURNSTILE_HOSTS);
  if (!config) return null;
  let hosts;
  try {
    const map = JSON.parse(config);
    if (!isObject(map)) throw new Error('Invalid configuration');
    if (!Object.hasOwn(map, accountSlug)) return null;
    hosts = map[accountSlug];
    if (!Array.isArray(hosts) || !hosts.length || hosts.some(host => typeof host !== 'string' || !host.trim())) {
      throw new Error('Invalid hostname configuration');
    }
  } catch {
    return { error: 'Verification temporarily unavailable. Please try again.', status: 503 };
  }
  if (trusted) return null;
  const secret = clean(process.env.LEAD_TURNSTILE_SECRET);
  if (!secret) return { error: 'Verification temporarily unavailable. Please try again.', status: 503 };
  const data = getFormIoData(body);
  const token = firstClean(data['cf-turnstile-response'], data.turnstileToken);
  if (!token || token.length > 2048) return { error: 'Please complete the security verification and try again.', status: 400 };
  try {
    const payload = { secret, response: token };
    const ip = getClientIp(req);
    if (ip) payload.remoteip = ip;
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Verification service unavailable');
    const result = await response.json();
    if (result.success !== true || result.action !== 'contact_lead'
      || !hosts.some(host => host.toLowerCase() === clean(result.hostname).toLowerCase())) {
      return { error: 'Please complete the security verification and try again.', status: 400 };
    }
    return null;
  } catch {
    return { error: 'Verification temporarily unavailable. Please try again.', status: 503 };
  }
}

function normalizeSource(value, fallback) {
  const source = clean(value).toLowerCase().replace(/[\s.-]+/g, '_');
  return ['website', 'manual', 'import', 'event', 'referral', 'form_io', 'formspree'].includes(source)
    ? source
    : fallback;
}

async function parseLeadRequest(req) {
  // Bound actual bytes, not just the caller's Content-Length.
  if (Number(req.headers.get('content-length')) > MAX_REQUEST_BYTES) {
    throw Object.assign(new Error('Submission is too large.'), { status: 413 });
  }
  const reader = req.body?.getReader();
  const chunks = [];
  let total = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_REQUEST_BYTES) {
          await reader.cancel();
          throw Object.assign(new Error('Submission is too large.'), { status: 413 });
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = Buffer.concat(chunks);
  const contentType = req.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const formData = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
      if ([...formData.values()].some(value => typeof value !== 'string')) {
        throw new Error('File uploads are not supported.');
      }
      return Object.fromEntries(formData.entries());
    }
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid submission format.'), { status: 400 });
  }
}

function getFormIoData(body) {
  if (body?.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    return body.data;
  }

  return body;
}

function getSubmissions(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.submissions)) return body.submissions;
  if (Array.isArray(body?.items)) return body.items;
  if (Array.isArray(body?.data)) return body.data;
  return [body];
}

function normalizeLeadPayload(body, req) {
  const data = getFormIoData(body);
  const queryAccountSlug = new URL(req.url).searchParams.get('accountSlug');
  const firstName = clean(data.firstName || data.first_name);
  const lastName = clean(data.lastName || data.last_name);
  const combinedName = [firstName, lastName].filter(Boolean).join(' ');
  const formIoSubmissionId = clean(body._id || body.submissionId || body.submission_id || data._id || data.submissionId || data.submission_id);
  const eventType = firstClean(data.eventType, data.event_type, data.event, body.eventType, body.event_type);
  const guestCount = firstClean(...[data.guestCount, data.guest_count, data.guests, body.guestCount, body.guest_count]
    .map(value => Number.isSafeInteger(value) ? String(value) : value));
  const eventDate = firstClean(data.eventDate, data.event_date, data.date, body.eventDate, body.event_date);
  const serviceStyle = firstClean(data.serviceStyle, data.service_style, body.serviceStyle, body.service_style);
  const interests = cleanList(data.interests || data.interestedIn || data.interested_in || data.whatInterested || data.what_interested || body.interests);
  const directMessage = firstClean(data.message, data.comments, data.notes, data.details, data.description, data.eventDetails, data.event_details, body.message, body.comments, body.notes, body.details, body.description, body.eventDetails, body.event_details);
  const eventSummary = [
    eventType && `Event type: ${eventType}`,
    guestCount && `Guest count: ${guestCount}`,
    eventDate && `Event date: ${eventDate}`,
    serviceStyle && `Service style: ${serviceStyle}`,
    interests && `Interested in: ${interests}`,
    directMessage,
  ].filter(Boolean).join('\n');

  return {
    accountSlug: firstClean(
      queryAccountSlug,
      data.accountSlug,
      data.account_slug,
      data.companySlug,
      data.company_slug,
      body.accountSlug,
      body.account_slug
    ),
    contactName: firstClean(
      data.contactName,
      data.contact_name,
      data.name,
      data.fullName,
      data.full_name,
      combinedName,
      body.contactName,
      body.contact_name,
      body.name
    ),
    email: firstClean(data.email, data.emailAddress, data.email_address, data.contactEmail, data.contact_email, body.email).toLowerCase(),
    phone: firstClean(data.phone, data.phoneNumber, data.phone_number, data.mobile, body.phone),
    companyName: firstClean(data.companyName, data.company_name, data.company, data.businessName, data.business_name, body.companyName, body.company_name),
    serviceInterest: firstClean(data.serviceInterest, data.service_interest, data.service, data.interest, data.projectType, data.project_type, eventType, body.serviceInterest, body.service_interest),
    message: eventSummary,
    directMessage, eventType, guestCount, serviceStyle,
    source: normalizeSource(firstClean(data.source, body.source), body.data ? 'form_io' : 'formspree'),
    consentToContact: asBoolean(data.consentToContact ?? data.consent_to_contact ?? data.consent ?? body.consentToContact ?? body.consent_to_contact ?? true),
    formIoSubmissionId,
  };
}

async function notifyBusiness({ business, lead }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.CONTACT_FROM_EMAIL || business.invoice_from_email || 'GizOps <notifications@updates.gizops.com>';
  const to = business.lead_notification_email || business.contact_email || process.env.ALERT_EMAIL;

  if (!apiKey) return { sent: false, reason: 'The email provider is not configured.' };
  if (!from || !to) return { sent: false, reason: 'The notification sender or recipient is not configured.' };

  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send({
    from,
    to,
    replyTo: lead.email,
    subject: `New website contact: ${lead.contact_name}`,
    text: [
      `New website contact for ${business.business_name}`,
      '',
      `Name: ${lead.contact_name}`,
      `Email: ${lead.email}`,
      `Phone: ${lead.phone || 'Not provided'}`,
      `Company: ${lead.company_name || 'Not provided'}`,
      `Interest: ${lead.service_interest || 'Not provided'}`,
      '',
      lead.message || 'No message provided.',
    ].join('\n'),
  });

  if (error) throw new Error(error.message || 'Lead notification email could not be sent.');

  return { sent: true, reason: null };
}

async function saveLead(body, req, trusted) {
  if (!isObject(body) || (body.data !== undefined && !isObject(body.data))) {
    return { error: 'Invalid submission format.', status: 400 };
  }
  if (hasHoneypot(body)) {
    console.warn('Blocked suspected lead spam.', { reason: 'honeypot' });
    return { success: true, filtered: true };
  }

  const {
    accountSlug, contactName, email, phone, companyName, serviceInterest,
    message, source, consentToContact, formIoSubmissionId,
    directMessage, eventType, guestCount, serviceStyle,
  } = normalizeLeadPayload(body, req);

  if (!accountSlug || !contactName || !email) {
    return { error: 'accountSlug, contactName, and email are required.', status: 400 };
  }

  if (!isEmail(email)) {
    return { error: 'A valid email address is required.', status: 400 };
  }

  if (
    accountSlug.length > 100
    || formIoSubmissionId.length > 200
    || contactName.length > 120
    || phone.length > 40
    || companyName.length > 160
    || serviceInterest.length > 160
    || message.length > 5000
  ) {
    return { error: 'One or more fields exceed the allowed length.', status: 400 };
  }

  const { data: account, error: accountError } = await supabaseAdmin
    .from('accounts')
    .select('id, is_active, business_profiles ( business_name, contact_email, invoice_from_email, lead_notification_email )')
    .eq('slug', accountSlug)
    .single();

  if (accountError || !account) {
    return { error: 'Company account was not found.', status: 404 };
  }

  if (!account.is_active) {
    return { error: 'Company account is not active.', status: 403 };
  }


  const verificationError = await verifyTurnstile(body, accountSlug, req, trusted);
  if (verificationError) return verificationError;
  const screening = classifyLead({ directMessage, accountSlug, eventType, guestCount, serviceStyle });
  const ipHash = trusted ? null : hashClientIp(req);
  const rateLimitStart = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString();
  const checks = [['email', email, EMAIL_RATE_LIMIT_MAX]];
  if (ipHash) checks.push(['metadata->>ip_hash', ipHash, IP_RATE_LIMIT_MAX]);
  for (const [field, value, limit] of checks) {
    const { count, error } = await supabaseAdmin.from('contact_leads')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', account.id).eq(field, value).gte('created_at', rateLimitStart);
    if (error || count == null) {
      console.error('Lead rate-limit check failed.');
      return { error: 'Submission temporarily unavailable. Please try again.', status: 503 };
    }
    if (count >= limit) return { error: 'Too many requests. Please wait a few minutes and try again.', status: 429 };
  }

  const duplicateStart = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
  const { data: recentMatches, error: duplicateError } = await supabaseAdmin
    .from('contact_leads')
    .select('id, created_at, message')
    .eq('account_id', account.id)
    .eq('email', email)
    .gte('created_at', duplicateStart)
    .limit(10);

  if (duplicateError) {
    console.error('Lead duplicate check failed.');
    return { error: 'Submission temporarily unavailable. Please try again.', status: 503 };
  } else {
    const duplicate = recentMatches?.find(item => clean(item.message) === clean(message));
    if (duplicate) {
      return {
        success: true,
        duplicate: true,
        emailNotification: { sent: false, reason: 'An identical recent submission already exists.' },
      };
    }
  }

  if (formIoSubmissionId && trusted) {
    const { data: existingLead, error: existingError } = await supabaseAdmin
      .from('contact_leads')
      .select('id, created_at')
      .eq('account_id', account.id)
      .contains('metadata', { form_io: { submission_id: formIoSubmissionId } })
      .maybeSingle();

    if (existingError) return { error: 'Submission temporarily unavailable. Please try again.', status: 503 };
    if (existingLead) {
      return {
        success: true,
        duplicate: true,
        emailNotification: { sent: false, reason: 'Form.io submission was already imported.' },
      };
    }
  }

  // Only reuse fingerprints from previously auto-quarantined records in this
  // same tenant. Manually flagged records may be genuine; never learn from them.
  if (screening.fingerprint && !screening.reasons.length) {
    const { data: matches, error } = await supabaseAdmin.from('contact_leads')
      .select('id').eq('account_id', account.id).eq('status', 'spam')
      .eq('metadata->spam_shield->>fingerprint', screening.fingerprint)
      .gte('created_at', new Date(Date.now() - CAMPAIGN_WINDOW_MS).toISOString()).limit(1);
    if (error) console.error('Spam campaign lookup unavailable.');
    else if (matches?.length) screening.reasons.push('repeat_spam_campaign');
  }
  const quarantined = screening.reasons.length > 0;

  const lead = {
    account_id: account.id,
    source,
    status: quarantined ? 'spam' : 'new',
    contact_name: contactName,
    email,
    phone: phone || null,
    company_name: companyName || null,
    service_interest: serviceInterest || null,
    message: message || null,
    consent_to_contact: Boolean(consentToContact),
    metadata: {
      ...(ipHash ? { ip_hash: ipHash } : {}),
      user_agent: req.headers.get('user-agent'),
      referer: req.headers.get('referer'),
      form_io: formIoSubmissionId && trusted ? { submission_id: formIoSubmissionId } : null,
      // Do not persist raw request bodies (including verification tokens).
      ...(quarantined ? { spam_shield: { version: SPAM_SHIELD_VERSION, reasons: screening.reasons,
        // Do not learn from a malformed field alone: a real visitor may retry.
        ...(screening.fingerprint && screening.reasons.some(reason => ['unsolicited_sales_pitch', 'unrelated_promotion', 'repeat_spam_campaign'].includes(reason))
          ? { fingerprint: screening.fingerprint } : {}) } } : {}),
    },
  };

  const { data: savedLead, error: leadError } = await supabaseAdmin
    .from('contact_leads')
    .insert(lead)
    .select('id, created_at')
    .single();

  if (leadError) {
    console.error('Lead insert failed.');
    return { error: 'Unable to save submission. Please try again.', status: 503 };
  }

  if (quarantined) {
    // Saved to the existing Spam view; no customer/owner notification.
    return { success: true, leadId: savedLead.id, createdAt: savedLead.created_at,
      emailNotification: { sent: false, reason: 'No notification was sent.' } };
  }
  const relatedBusiness = account.business_profiles;
  const business = (Array.isArray(relatedBusiness) ? relatedBusiness[0] : relatedBusiness) ?? {};
  let emailNotification = { sent: false, reason: 'No business contact email found.' };

  if (business.lead_notification_email || business.contact_email || process.env.ALERT_EMAIL) {
    try {
      emailNotification = await notifyBusiness({ business, lead });
    } catch (error) {
      emailNotification = { sent: false, reason: error.message ?? 'Email notification failed.' };
    }
  }

  return {
    success: true,
    leadId: savedLead.id,
    createdAt: savedLead.created_at,
    emailNotification,
  };
}

export async function POST(req) {
  try {
    const body = await parseLeadRequest(req);
    const trusted = trustedWebhook(req);
    const wrapped = Array.isArray(body) || (isObject(body) && (body.data !== undefined
      || body.submissions !== undefined || body.items !== undefined));
    const submissions = getSubmissions(body);
    const isBatch = Array.isArray(body) || (isObject(body) && [body.submissions, body.items, body.data].some(Array.isArray));
    // Bulk imports are privileged even when a caller supplies only one item.
    // Preserve existing single provider webhook while its integration is verified.
    if ((isBatch || (wrapped && clean(process.env.LEAD_WEBHOOK_SECRET))) && !trusted) {
      return json({ error: 'Invalid webhook credentials.' }, 401);
    }
    if (!submissions.length || submissions.length > MAX_BATCH_SIZE || submissions.some(item => !isObject(item))) {
      return json({ error: 'Invalid submission format or batch size.' }, 400);
    }

    if (submissions.length > 1) {
      const results = [];

      for (const submission of submissions) {
        results.push(await saveLead(submission, req, trusted));
      }

      const failed = results.filter(result => result.error);
      return json({
        success: failed.length === 0,
        imported: results.filter(result => result.success && !result.duplicate && !result.filtered).length,
        duplicates: results.filter(result => result.duplicate).length,
        failed: failed.length,
        results,
      }, failed.length ? 207 : 200);
    }

    const result = await saveLead(submissions[0], req, trusted);
    return json(result, result.status ?? 200);
  } catch (error) {
    if (error.status === 400 || error.status === 413) return json({ error: error.message }, error.status);
    console.error('Lead intake failed.');
    return json({ error: 'Failed to capture contact lead. Please try again.' }, 500);
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
