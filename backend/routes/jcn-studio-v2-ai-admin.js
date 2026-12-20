'use strict';

const url = '/api/admin/studio-v2/ai-design';
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

module.exports = function registerAdminAI({ app, verifyStaffToken, allowRoles, quota, paidEnabled }) {
  const auth = [verifyStaffToken, allowRoles('admin')];
  async function handle(req, res) {
    res.set('Cache-Control', 'no-store');
    const options = req.method === 'PUT' ? req.body : undefined;
    if (req.method === 'PUT' && (typeof options?.enabled !== 'boolean' ||
        !integer(options.customerLimit, 1, 100) || !integer(options.globalLimit, 1, 1000) ||
        !integer(options.budgetCents, 0, 10000000) || Object.keys(options).length !== 4)) {
      return res.status(400).json({ code: 'invalid_settings' });
    }
    try {
      const settings = await quota.admin(req.staff.id, options);
      if (typeof settings?.enabled !== 'boolean') throw Error('Invalid response');
      res.json({ settings, access: quota.mode, paidSwitch: paidEnabled() });
    } catch {
      res.status(503).json({ code: 'settings_unavailable' });
    }
  }
  app.get(url, ...auth, handle);
  app.put(url, ...auth, handle);
};
