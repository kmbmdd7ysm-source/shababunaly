import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import Newsletter from '../../src/components/common/Newsletter';
import ContactPage from '../../src/pages/ContactPage';
import TurnstileWidget from '../../src/components/security/TurnstileWidget';
import { disableAnalytics, initAnalytics } from '../../src/utils/analytics';
import { installGlobalErrorMonitoring, reportClientError } from '../../src/services/telemetry';

// The widget reads this setting when its module loads. Keep all provider access local to jsdom.
vi.hoisted(() => {
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '');
});

const widgetScript = 'script[data-shababuna-turnstile]';

beforeEach(() => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('VITE_GA_MEASUREMENT_ID', '');
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
});

afterEach(() => {
  cleanup();
  disableAnalytics();
  document.querySelectorAll(widgetScript).forEach((script) => script.remove());
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
  localStorage.removeItem(STORAGE_KEYS.language);
  sessionStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function enter(input, value) {
  fireEvent.change(input, { target: { value } });
}

function formBody(index = 0) {
  const [path, request] = fetch.mock.calls[index];
  expect(path).toBe('/api/formspree');
  expect(request).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
  return JSON.parse(request.body);
}

describe('Newsletter signup', () => {
  test('checks the email and explicit consent independently before sending', () => {
    render(
      <LanguageProvider>
        <Newsletter />
      </LanguageProvider>,
    );
    const email = screen.getByRole('textbox', { name: 'Your email' });
    const submit = screen.getByRole('button', { name: 'Subscribe' });
    enter(email, 'bad@address');
    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
    enter(email, 'reader@example.test');
    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Please enter your email and confirm consent.',
    );
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(submit).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([
    ['section', false, 'en', 'Subscribe', 'Subscribing…', 'You are in. Welcome to Shababuna.'],
    ['footer', true, 'ar', 'اشترك', 'جاري الاشتراك…', 'تم اشتراكك. مرحباً بك في شبابنا.'],
  ])(
    'records a successful %s signup only after the provider accepts it',
    async (source, compact, lang, submit, pending, success) => {
      localStorage.setItem(STORAGE_KEYS.language, lang);
      vi.stubGlobal('gtag', vi.fn());
      initAnalytics(true);
      fetch.mockResolvedValueOnce(Response.json({ ok: true }));
      render(
        <LanguageProvider>
          <Newsletter compact={compact} />
        </LanguageProvider>,
      );
      enter(screen.getByRole('textbox'), 'Reader@Example.test');
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: submit }));
      expect(screen.getByRole('button', { name: pending })).toBeDisabled();
      expect(window.gtag).not.toHaveBeenCalled();
      expect(await screen.findByRole('status')).toHaveTextContent(success);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(formBody()).toMatchObject({
        email: 'reader@example.test',
        source: 'newsletter',
        subject: 'Shababuna newsletter subscription',
        consent: 'true',
        turnstileToken: 'verification-not-configured',
      });
      expect(window.gtag).toHaveBeenCalledExactlyOnceWith('event', 'newsletter_success', {
        source,
      });
    },
  );

  test('keeps consent and the retry ID when a failed signup needs a fresh verification token', async () => {
    configureVerification();
    const { default: VerifiedNewsletter } = await import('../../src/components/common/Newsletter');
    const { LanguageProvider: Provider } = await import('../../src/context/LanguageContext');
    fetch
      .mockResolvedValueOnce(Response.json({ ok: false, error: 'Unavailable' }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    render(
      <Provider>
        <VerifiedNewsletter />
      </Provider>,
    );
    const api = { render: vi.fn(() => 'signup'), remove: vi.fn() };
    vi.stubGlobal('turnstile', api);
    fireEvent.load(document.querySelector(widgetScript));
    const challenge = api.render.mock.calls[0][1];
    act(() => challenge.callback('first-fixture'));
    const email = screen.getByRole('textbox');
    const consent = screen.getByRole('checkbox');
    const submit = screen.getByRole('button', { name: 'Subscribe' });
    enter(email, 'reader@example.test');
    fireEvent.click(consent);
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    );
    expect(email).toHaveValue('reader@example.test');
    expect(consent).toBeChecked();
    expect(submit).toBeEnabled();
    const { idempotencyKey, turnstileToken } = formBody();
    expect(idempotencyKey).toBeTruthy();
    expect(turnstileToken).toBe('first-fixture');
    expect(JSON.stringify(sessionStorage)).toContain(idempotencyKey);
    expect(JSON.stringify(sessionStorage)).not.toContain('reader@example.test');
    act(() => challenge['expired-callback']());
    act(() => challenge.callback('refreshed-fixture'));
    fireEvent.click(submit);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent('You are in.');
    expect(formBody(1)).toMatchObject({ idempotencyKey, turnstileToken: 'refreshed-fixture' });
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('signup');
    expect(JSON.stringify(sessionStorage)).not.toContain(idempotencyKey);
  });

  test('still blocks incomplete submissions and permits retry when the language provider is absent', async () => {
    render(<Newsletter />);
    const submit = screen.getByRole('button');
    fireEvent.click(submit);
    enter(screen.getByRole('textbox'), 'reader@example.test');
    fireEvent.click(submit);
    expect(submit).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    await waitFor(() => expect(submit).toBeEnabled());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toHaveValue('reader@example.test');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

function renderContact(route = '/contact', lang = 'en') {
  localStorage.setItem(STORAGE_KEYS.language, lang);
  render(
    <MemoryRouter initialEntries={[route]}>
      <LanguageProvider>
        <ContactPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe('Contact form', () => {
  test('rejects whitespace, malformed email and missing consent before any request', () => {
    renderContact();
    expect(screen.getByRole('combobox')).toHaveValue('general');
    expect(screen.queryByRole('textbox', { name: 'Order number' })).not.toBeInTheDocument();
    enter(screen.getByRole('textbox', { name: 'Full name' }), '   ');
    enter(screen.getByRole('textbox', { name: 'Email' }), 'bad@address');
    enter(screen.getByRole('textbox', { name: 'How can we help?' }), '  ');
    fireEvent.click(screen.getByRole('button', { name: 'Send Message' }));
    expect(screen.getAllByText('Required')).toHaveLength(2);
    expect(screen.getByText('Enter a valid email')).toBeVisible();
    expect(screen.getByText('Please accept before sending')).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('preserves order details and the selected country across a failed send and successful retry', async () => {
    fetch
      .mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    renderContact();
    enter(screen.getByRole('combobox'), 'order');
    enter(screen.getByRole('textbox', { name: 'Order number' }), 'TEST-102');
    enter(screen.getByRole('textbox', { name: 'Full name' }), 'Fixture Customer');
    enter(screen.getByRole('textbox', { name: 'Email' }), 'Order@Example.test');
    enter(screen.getByRole('textbox', { name: 'Phone / WhatsApp' }), '+1 202 555 0142');
    enter(screen.getByRole('textbox', { name: 'Organization' }), 'Fixture Team');
    enter(screen.getByRole('textbox', { name: 'How can we help?' }), 'Order status fixture');
    fireEvent.click(screen.getByRole('button', { name: /Country|Libya/ }));
    const search = screen.getByRole('combobox', { name: 'Search countries' });
    enter(search, 'TN');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    const send = screen.getByRole('button', { name: 'Send Message' });
    fireEvent.click(send);
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(await screen.findByText(/Sending failed/)).toBeVisible();
    expect(send).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Order number' })).toHaveValue('TEST-102');
    expect(screen.getByRole('checkbox')).toBeChecked();
    const first = formBody();
    expect(first).toMatchObject({
      type: 'order',
      subject: 'Shababuna contact · order',
      name: 'Fixture Customer',
      email: 'order@example.test',
      phone: '+1 202 555 0142',
      country: 'TN',
      organization: 'Fixture Team',
      orderNumber: 'TEST-102',
      message: 'Order status fixture',
      language: 'en',
      turnstileToken: 'verification-not-configured',
    });
    expect(first.idempotencyKey).toBeTruthy();
    fireEvent.click(send);
    expect(await screen.findByRole('heading', { name: 'Message received.' })).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(formBody(1).idempotencyKey).toBe(first.idempotencyKey);
  });

  test('loads an Arabic inquiry from the URL and submits it in the current language', async () => {
    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    renderContact('/contact?type=wholesale', 'ar');
    expect(screen.getByRole('combobox')).toHaveValue('wholesale');
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
    enter(screen.getByRole('textbox', { name: 'الاسم الكامل' }), 'فريق تجريبي');
    enter(screen.getByRole('textbox', { name: 'البريد الإلكتروني' }), 'fixture@example.test');
    enter(screen.getByRole('textbox', { name: 'كيف يمكننا مساعدتك؟' }), 'طلب تجريبي');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'إرسال الرسالة' }));
    expect(await screen.findByRole('heading', { name: 'تم استلام رسالتك.' })).toBeVisible();
    expect(formBody()).toMatchObject({
      type: 'wholesale',
      country: 'LY',
      language: 'ar',
      message: 'طلب تجريبي',
      subject: 'Shababuna contact · wholesale',
    });
  });
});

// Import again with the public fixture key so the original widget follows its configured path.
// jsdom does not fetch subresources. The tests deliver the script load event locally.
function configureVerification() {
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '   fixture-key   ');
  vi.resetModules();
}

async function configuredWidget() {
  configureVerification();
  return (await import('../../src/components/security/TurnstileWidget')).default;
}

describe('Bot verification', () => {
  test('reports unavailable verification in both languages and only skips it when optional', () => {
    const onToken = vi.fn();
    const { rerender, container } = render(<TurnstileWidget onToken={onToken} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Request verification is temporarily unavailable.',
    );
    rerender(<TurnstileWidget onToken={onToken} language="ar" />);
    expect(screen.getByRole('status')).toHaveTextContent('التحقق من الطلب غير متاح مؤقتًا.');
    expect(onToken).not.toHaveBeenCalled();
    rerender(<TurnstileWidget onToken={onToken} optionalWhenUnconfigured />);
    expect(container).toBeEmptyDOMElement();
    expect(onToken).toHaveBeenCalledExactlyOnceWith('verification-not-configured');
    expect(document.querySelector(widgetScript)).toBeNull();
  });

  test('provides the local token in development with no configured key', () => {
    vi.stubEnv('DEV', true);
    const onToken = vi.fn();
    render(<TurnstileWidget onToken={onToken} />);
    expect(screen.getByLabelText('Bot verification')).toBeVisible();
    expect(onToken).toHaveBeenCalledExactlyOnceWith('test-pass');
    expect(document.querySelector(widgetScript)).toBeNull();
  });

  test('normalizes actions, clears expired or failed tokens and removes previous widget IDs', async () => {
    const Widget = await configuredWidget();
    const onToken = vi.fn();
    const action = 'Order: pickup_7-!' + 'x'.repeat(40);
    const { rerender, unmount } = render(
      <Widget language="ar" action={action} onToken={onToken} />,
    );
    const script = document.querySelector(widgetScript);
    expect(script.src).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    );
    expect(script.async).toBe(true);
    expect(script.defer).toBe(true);
    const api = {
      render: vi.fn().mockReturnValueOnce(0).mockReturnValueOnce('second'),
      remove: vi.fn(),
    };
    vi.stubGlobal('turnstile', api);
    fireEvent.load(script);
    fireEvent.load(script);
    expect(api.render).toHaveBeenCalledTimes(1);
    const [host, options] = api.render.mock.calls[0];
    expect(host).toBe(screen.getByLabelText('التحقق الآلي'));
    expect(options).toMatchObject({
      sitekey: 'fixture-key',
      language: 'ar',
      theme: 'light',
      action: 'Orderpickup_7-' + 'x'.repeat(18),
    });
    options.callback('first-fixture');
    options['expired-callback']();
    options.callback('second-fixture');
    options['error-callback']();
    expect(onToken.mock.calls).toEqual([['first-fixture'], [''], ['second-fixture'], ['']]);

    rerender(<Widget action="" language="en" onToken={onToken} />);
    expect(api.remove).toHaveBeenCalledExactlyOnceWith(0);
    expect(api.render).toHaveBeenLastCalledWith(
      screen.getByLabelText('Bot verification'),
      expect.objectContaining({ language: 'en', action: 'form-submit' }),
    );
    expect(document.querySelectorAll(widgetScript)).toHaveLength(1);
    unmount();
    expect(api.remove.mock.calls).toEqual([[0], ['second']]);
  });

  test('shares the loading script between forms and ignores a load after unmount', async () => {
    const Widget = await configuredWidget();
    const first = render(<Widget onToken={vi.fn()} />);
    const onToken = vi.fn();
    const second = render(<Widget onToken={onToken} />);
    expect(document.querySelectorAll(widgetScript)).toHaveLength(1);
    first.unmount();
    const api = { render: vi.fn(() => 'remaining-widget'), remove: vi.fn() };
    vi.stubGlobal('turnstile', api);
    fireEvent.load(document.querySelector(widgetScript));
    expect(api.render).toHaveBeenCalledExactlyOnceWith(
      screen.getByLabelText('Bot verification'),
      expect.objectContaining({ language: 'en', action: 'form-submit' }),
    );
    api.render.mock.calls[0][1].callback('fixture-token');
    expect(onToken).toHaveBeenCalledExactlyOnceWith('fixture-token');
    second.unmount();
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('remaining-widget');
  });

  test('does not issue a token when the script loads without a usable provider', async () => {
    const Widget = await configuredWidget();
    const onToken = vi.fn();
    const { unmount } = render(<Widget onToken={onToken} />);
    fireEvent.load(document.querySelector(widgetScript));
    unmount();
    expect(onToken).not.toHaveBeenCalled();
  });
});

function clientErrorBody(index = 0) {
  const [url, options] = fetch.mock.calls[index];
  expect(url).toBe('/api/client-error');
  expect(options).toMatchObject({
    credentials: 'same-origin',
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
  });
  return JSON.parse(options.body);
}

describe('Client error reporting', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { sendBeacon: undefined });
    fetch.mockResolvedValue(new Response(null, { status: 204 }));
  });

  test('keeps transfer destinations and proof data out of client diagnostics', () => {
    reportClientError(new Error('beneficiary=Private Holder'), {
      bank: 'private',
      beneficiary: 'Private Holder',
      iban: 'private',
      receipt: 'private',
      detail: 'account holder: Private Holder',
    });
    expect(JSON.stringify(clientErrorBody())).not.toMatch(/private|holder/i);
  });

  test('redacts identifiers, limits context and omits the query and fragment', () => {
    window.history.replaceState(null, '', '/contact?source=private#private');
    try {
      reportClientError(
        {
          name: 'InputError',
          message: 'reader@example.test +1-202-555-0136 token=fixture',
          code: 'FORM',
        },
        {
          customerEmail: 'reader@example.test',
          billingAddress: 'private',
          phoneNumber: '+1 202 555 0136',
          password: 'private',
          retry: false,
          count: 2,
          reason: null,
          labels: ['visible', 'reader@example.test', 'secret:fixture'],
          detail: 'x'.repeat(400),
          ...Object.fromEntries(Array.from({ length: 24 }, (_, n) => ['extra' + n, n])),
        },
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      const payload = clientErrorBody();
      expect(payload).toMatchObject({
        event: 'client_error',
        name: 'InputError',
        message: '[email] [phone] token=[redacted]',
        code: 'FORM',
        path: '/contact',
        context: {
          customerEmail: '[redacted]',
          billingAddress: '[redacted]',
          phoneNumber: '[redacted]',
          password: '[redacted]',
          retry: false,
          count: 2,
          reason: null,
          labels: 'visible,[email],secret=[redacted]',
          detail: 'x'.repeat(300),
        },
      });
      expect(Object.keys(payload.context)).toHaveLength(24);
      expect(payload.context).not.toHaveProperty('extra23');
      expect(JSON.stringify(payload)).not.toMatch(/private|example\.test|555[- ]0136|fixture/);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  test('bounds oversized messages, names and codes and tolerates missing browser metadata', () => {
    vi.stubGlobal('location', undefined);
    reportClientError(
      { name: 'N'.repeat(105), message: 'M'.repeat(700), code: 'C'.repeat(105) },
      null,
    );
    expect(clientErrorBody()).toMatchObject({
      name: 'N'.repeat(100),
      message: 'M'.repeat(600),
      code: 'C'.repeat(100),
      context: {},
      path: '',
    });
    reportClientError(undefined);
    expect(clientErrorBody(1)).toMatchObject({
      name: 'Error',
      message: 'Unknown error',
      code: '',
      context: {},
    });
  });

  test('prefers a JSON beacon and contains transport failures without retrying recursively', async () => {
    const sendBeacon = vi
      .fn()
      .mockReturnValueOnce(true)
      .mockImplementationOnce(() => {
        throw new Error('Browser blocked beacon');
      });
    vi.stubGlobal('navigator', { sendBeacon });
    reportClientError(new Error('Failed for reader@example.test'));
    expect(sendBeacon).toHaveBeenCalledExactlyOnceWith('/api/client-error', expect.any(Blob));
    const body = sendBeacon.mock.calls[0][1];
    expect(body.type).toBe('application/json');
    const text = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(body);
    });
    expect(JSON.parse(text)).toMatchObject({ message: 'Failed for [email]' });
    expect(() => reportClientError('blocked')).not.toThrow();
    expect(sendBeacon).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  test('handles offline fetch rejection without repeating the report', async () => {
    fetch.mockRejectedValueOnce(new Error('Offline'));
    reportClientError('Offline', 'invalid context');
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(clientErrorBody()).toMatchObject({ message: 'Offline', context: {} });
  });

  test('installs listeners once and distinguishes errors, text-only errors and rejected promises', () => {
    // Isolate event dispatch from Vitest's own uncaught error handlers.
    const events = new EventTarget();
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
    vi.stubGlobal('__shababunaErrorMonitoringInstalled', undefined);
    installGlobalErrorMonitoring();
    installGlobalErrorMonitoring();
    events.dispatchEvent(
      new ErrorEvent('error', { error: new TypeError('Invalid detail'), message: 'Fallback' }),
    );
    events.dispatchEvent(new ErrorEvent('error', { message: 'Script failed' }));
    events.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: 'Request failed' }),
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(clientErrorBody()).toMatchObject({
      name: 'TypeError',
      message: 'Invalid detail',
      context: { source: 'window.error' },
    });
    expect(clientErrorBody(1)).toMatchObject({
      message: 'Script failed',
      context: { source: 'window.error' },
    });
    expect(clientErrorBody(2)).toMatchObject({
      message: 'Request failed',
      context: { source: 'unhandledrejection' },
    });
  });
});
