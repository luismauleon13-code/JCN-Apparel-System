const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const nodemailer = require('nodemailer');
const createService = require('../backend/services/notification-service');

// Nodemailer's JSON transport is an in-memory sink: no DNS, SMTP, credentials,
// or network calls. Never import server.js or the live Supabase client.
const sink = () => nodemailer.createTransport({ jsonTransport: true });
const serverSource = fs.readFileSync(require.resolve('../server.js'), 'utf8');
function messages(email = 'recipient@example.invalid') {
  return [...serverSource.matchAll(/await transporter\.sendMail\((\{[\s\S]*?)\n\s*\}\);/g)].map(match =>
    vm.runInNewContext('(' + match[1] + '\n})', {
      process: { env: { EMAIL_USER: 'sender@example.invalid' } },
      cleanEmail: email, email, otp: '123456', newOtp: '654321'
    }));
}

test('Nodemailer initializes the existing Gmail transport without connecting', () => {
  const transport = nodemailer.createTransport({ service: 'gmail', auth: {
    user: 'sender@example.invalid', pass: 'fixture-only'
  } });
  assert.equal(typeof transport.sendMail, 'function');
  assert.equal(transport.transporter.options.host, 'smtp.gmail.com');
  transport.close();
});

test('all four actual OTP and recovery templates serialize through real Nodemailer', async () => {
  const templates = messages();
  assert.equal(templates.length, 4);
  assert.deepEqual(templates.map(x => x.subject), [
    'JCN Email Verification Code', 'JCN New Verification Code',
    'JCN Customer Password Reset OTP', 'JCN Password Reset OTP'
  ]);
  for (const [i, message] of templates.entries()) {
    const result = await sink().sendMail(message);
    const parsed = JSON.parse(result.message);
    assert.deepEqual(result.envelope.to, ['recipient@example.invalid']);
    assert.match(parsed.html, new RegExp(i === 1 ? '654321' : '123456'));
    assert.match(parsed.html, /5 minutes/);
    assert.equal(parsed.subject, message.subject);
    assert.equal(result.envelope.from, 'sender@example.invalid');
  }
});

function queueFixture({ attempts = 0, status = 'pending', next = new Date(0).toISOString(), fail = false, emailEnv = { VERCEL_ENV: "production" } } = {}) {
  let row = { id: '11111111-1111-4111-8111-111111111111', attempts,
    max_attempts: 3, status, next_attempt_at: next,
    recipient_email: 'recipient@example.invalid', recipient_name: 'Fixture',
    subject: 'Order update', html_content: '<p>Fixture order update</p>', text_content: 'Fixture order update' };
  const delivered = [];
  const realTransport = sink();
  // Mock the external delivery result only; message composition uses Nodemailer.
  const transporter = { async sendMail(message) {
    const result = await realTransport.sendMail(message);
    delivered.push(JSON.parse(result.message));
    if (fail) throw new Error('Fixture SMTP rejection');
    return { ...result, accepted: ['recipient@example.invalid'] };
  } };
  const supabase = { from(table) {
    assert.equal(table, 'jcn_email_queue');
    let patch; const filters = [];
    const execute = () => {
      if (!filters.every(([k, v]) => row[k] === v)) return { data: null, error: null };
      if (patch) row = { ...row, ...patch };
      return { data: { ...row }, error: null };
    };
    const query = { select() { return query; }, update(value) { patch = value; return query; },
      eq(k, v) { filters.push([k, v]); return query; },
      maybeSingle: async () => execute(),
      then(resolve, reject) { return Promise.resolve().then(execute).then(resolve, reject); }
    };
    return query;
  } };
  return { service: createService({ supabase, transporter, emailEnv }), delivered,
    row: () => row, id: row.id };
}

test('notification processing records success and does not resend a sent message', async () => {
  const f = queueFixture();
  assert.deepEqual(await f.service.processEmail(f.id), { processed: true, sent: true });
  assert.equal(f.row().status, 'sent');
  assert.equal(f.row().attempts, 1);
  assert.equal(f.delivered[0].subject, 'Order update');
  assert.equal(f.delivered[0].text, 'Fixture order update');
  assert.equal((await f.service.processEmail(f.id)).processed, false);
  assert.equal(f.delivered.length, 1);
});

test('delivery rejection schedules retries and stops at max attempts', async () => {
  for (const attempts of [0, 1, 2]) {
    const f = queueFixture({ attempts, fail: true });
    const before = Date.now();
    const result = await f.service.processEmail(f.id);
    assert.equal(result.sent, false);
    assert.equal(result.retryScheduled, attempts < 2);
    assert.equal(f.row().status, 'failed');
    assert.match(f.row().last_error, /Fixture SMTP rejection/);
    if (attempts < 2) {
      assert.ok(Date.parse(f.row().next_attempt_at) >= before + 5 * 2 ** attempts * 60000);
    } else assert.equal(f.row().next_attempt_at, null);
  }
});

test('future, exhausted and already processing queue entries never reach delivery', async () => {
  for (const options of [{ attempts: 3 }, { status: 'processing' }, { next: new Date(Date.now() + 60000).toISOString() }]) {
    const f = queueFixture(options);
    assert.equal((await f.service.processEmail(f.id)).processed, false);
    assert.equal(f.delivered.length, 0);
  }
});

test('queue rejects malformed and multiple recipients before any database access', async () => {
  const service = createService({ supabase: { from() { assert.fail('Invalid recipient reached database'); } }, transporter: sink(), emailEnv: { VERCEL_ENV: "production" } });
  for (const email of ['', 'invalid', 'a@example.invalid,b@example.invalid', 'a@example.invalid\r\nBcc: b@example.invalid']) {
    assert.equal((await service.queueEmail({ notification: {}, recipient: { email } })).queued, false);
  }
});

// Suppressed workers leave existing rows and retry counters untouched.
test('protected Preview must suppress queued delivery', async t => {
  for (const key of ['VERCEL_ENV', 'VERCEL_TARGET_ENV']) {
    const previous = process.env[key];
    process.env[key] = 'preview';
    try {
      const f = queueFixture({ emailEnv: process.env });
      const before = { ...f.row() };
      assert.equal((await f.service.processEmail(f.id)).suppressed, true);
      assert.equal((await f.service.processEmailQueue()).suppressed, true);
      assert.deepEqual(f.row(), before);
      assert.equal(f.delivered.length, 0, `${key}=preview must suppress delivery`);
    } finally {
      if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    }
  }
});
