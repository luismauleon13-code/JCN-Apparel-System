// Studio V2 quote-only endpoint. Register explicitly before your /api 404 handler.
const { makeQuote, QuoteError } = require('../services/jcn-studio-v2-pricing');

module.exports = function registerJCNStudioV2Quote({ app, supabase, verifyCustomerToken, env = process.env }) {
  if (!app?.post || typeof verifyCustomerToken !== 'function') {
    throw new Error('Studio V2 quote route needs app and verifyCustomerToken.');
  }
  app.post('/api/customer/studio-v2/quote', verifyCustomerToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const customerId = req.customer?.id || req.customer?.user_id || req.customer?.sub;
    if (!customerId) {
      return res.status(401).json({ success: false, message: 'Customer login required.' });
    }
    try {
      const quote = await makeQuote({ supabase, env, input: req.body });
      return res.json(quote);
    } catch (error) {
      const safe = error instanceof QuoteError;
      if (!safe) console.error('STUDIO V2 QUOTE:', error);
      return res.status(safe ? error.status : 500).json({
        success: false,
        message: safe ? error.message : 'Unable to calculate Studio V2 quote.'
      });
    }
  });
};
