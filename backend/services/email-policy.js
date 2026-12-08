// Preview always wins, including when a caller explicitly enables local email.
function deliveryAllowed(env = process.env) {
  const scopes = [env.VERCEL_ENV, env.VERCEL_TARGET_ENV]
    .filter(value => value !== undefined).map(value => String(value).trim().toLowerCase());
  if (scopes.includes('preview')) return false;
  if (scopes.some(value => !['production', 'development'].includes(value))) return false;
  if (new Set(scopes).size > 1) return false;
  if (env.JCN_EMAIL_ENABLED !== undefined && !['true', 'false'].includes(env.JCN_EMAIL_ENABLED)) return false;
  if (env.JCN_EMAIL_ENABLED === 'false') return false;
  if (scopes.length) {
    return scopes[0] === 'production' || env.JCN_EMAIL_ENABLED === 'true';
  }
  if (env.VERCEL) return false; // Hosted environment without a valid deployment scope.
  if (env.NODE_ENV === 'production') return true;
  return ['development', 'test'].includes(env.NODE_ENV) && env.JCN_EMAIL_ENABLED === 'true';
}

function assertEmailDelivery(env = process.env) {
  if (deliveryAllowed(env)) return;
  const error = new Error('Email delivery is disabled in this environment. No email was sent.');
  error.code = 'EMAIL_SUPPRESSED';
  throw error;
}

// Lazy construction and a check on every send prevent SMTP use in Preview.
function createEmailTransport(options, { env = process.env, createTransport } = {}) {
  let transport;
  return {
    async sendMail(message) {
      assertEmailDelivery(env);
      if (!transport) transport = (createTransport || require('nodemailer').createTransport)(options);
      return transport.sendMail(message);
    }
  };
}

module.exports = { deliveryAllowed, assertEmailDelivery, createEmailTransport };
