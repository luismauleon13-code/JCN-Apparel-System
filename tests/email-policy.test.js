const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { deliveryAllowed, assertEmailDelivery, createEmailTransport } = require('../backend/services/email-policy');
const createService = require('../backend/services/notification-service');

test('suppressed queue entry points never access storage or an injected raw transport', async () => {
  for (const emailEnv of [{}, { VERCEL_ENV: 'preview' }, { VERCEL_TARGET_ENV: 'preview' }, { VERCEL_ENV: 'invalid' }]) {
    const service = createService({ emailEnv,
      supabase: { from() { assert.fail('Suppressed worker accessed storage'); } },
      transporter: { sendMail() { assert.fail('Raw transport bypassed policy'); } }
    });
    assert.equal((await service.queueEmail({ notification: {}, recipient: {} })).suppressed, true);
    for (let i = 0; i < 3; i++) {
      assert.equal((await service.processEmail('fixture')).retryScheduled, false);
      assert.equal((await service.processEmailQueue()).processed, 0);
    }
  }
});

test('email policy fails closed for missing, invalid and conflicting environments', () => {
  for (const env of [{}, { NODE_ENV: 'unknown' }, { VERCEL: '1' },
    { VERCEL_ENV: '' }, { VERCEL_ENV: 'staging' },
    { VERCEL_ENV: 'production', VERCEL_TARGET_ENV: 'development' },
    { VERCEL_ENV: 'production', JCN_EMAIL_ENABLED: 'yes' },
    { NODE_ENV: 'development' }, { NODE_ENV: 'production', JCN_EMAIL_ENABLED: 'false' }]) {
    assert.equal(deliveryAllowed(env), false, JSON.stringify(env));
  }
  for (const env of [{ VERCEL_ENV: 'production' }, { NODE_ENV: 'production' },
    { NODE_ENV: 'development', JCN_EMAIL_ENABLED: 'true' }]) assert.equal(deliveryAllowed(env), true);
});

test('Preview blocks lazy transport creation and cannot be overridden', async () => {
  for (const key of ['VERCEL_ENV', 'VERCEL_TARGET_ENV']) {
    const env = { [key]: 'preview', NODE_ENV: 'production', JCN_EMAIL_ENABLED: 'true' };
    const transport = createEmailTransport({}, { env, createTransport() { assert.fail('SMTP created'); } });
    await assert.rejects(transport.sendMail({}), { code: 'EMAIL_SUPPRESSED' });
  }
});

test('production transport delivers unchanged messages and rechecks policy on every send', async () => {
  const env = { VERCEL_ENV: 'production' }; let creations = 0; let sends = 0;
  const message = { to: 'fixture@example.invalid', subject: 'OTP' };
  const transport = createEmailTransport({ service: 'gmail' }, { env, createTransport(options) {
    creations++; assert.equal(options.service, 'gmail');
    return { async sendMail(input) { assert.equal(input, message); sends++; return { accepted: [input.to] }; } };
  } });
  assert.deepEqual(await transport.sendMail(message), { accepted: [message.to] });
  await transport.sendMail(message);
  env.VERCEL_ENV = 'preview';
  await assert.rejects(transport.sendMail(message), { code: 'EMAIL_SUPPRESSED' });
  assert.equal(creations, 1); assert.equal(sends, 2);
});

// Exercise the actual route handler bodies without starting the server or
// constructing live provider clients. Any database or transport access fails.
for (const route of ['send-otp', 'resend-otp', 'forgot-password', 'admin-forgot-password']) {
  test(`Preview ${route} returns failure before creating an OTP or using providers`, async () => {
    const source = fs.readFileSync(require.resolve('../server.js'), 'utf8');
    const start = source.indexOf(`app.post("/api/auth/${route}",`);
    assert.ok(start >= 0);
    const end = source.indexOf('\n});', start);
    let handler;
    const email = 'fixture@example.invalid';
    const saved = { otp: '654321', otp_method: 'email', phone: 'fixture', expiresAt: Date.now() + 60000 };
    const otpStore = { [email]: saved }; const resetOtps = {};
    const env = { VERCEL_ENV: 'preview' };
    vm.runInNewContext(source.slice(start, end + 4), {
      app: { post(path, callback) { handler = callback; } },
      assertEmailDelivery: () => assertEmailDelivery(env),
      normalizeRegistrationEmail: value => String(value || '').trim().toLowerCase(),
      generateRegistrationOtp() { assert.fail('Suppression must precede OTP creation'); },
      otpStore, resetOtps,
      transporter: { sendMail() { assert.fail('Suppressed route used transport'); } },
      supabase: { from() { assert.fail('Suppressed route used database'); } },
      console: { error() {} }
    });
    const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
    await handler({ body: { email, username: 'fixture', phone: 'fixture', otp_method: 'email' } }, res);
    assert.ok(res.code >= 400); assert.equal(res.data.success, false);
    assert.match(res.data.message, /disabled|No email was sent/);
    assert.equal(otpStore[email], saved); assert.deepEqual(resetOtps, {});
  });
}
