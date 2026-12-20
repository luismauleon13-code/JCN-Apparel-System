(() => {
  'use strict';
  const form = document.getElementById('aiAdminForm');
  const status = document.getElementById('aiAdminStatus');
  const fieldset = form.querySelector('fieldset');
  const fields = form.elements;
  const money = micros => '$' + (micros / 1e6).toFixed(4);
  const dates = new Intl.DateTimeFormat('en-PH', { timeZone:'Asia/Manila', dateStyle:'medium', timeStyle:'short' });
  let loading = false;
  async function request(options) {
    if (loading) return;
    loading = fieldset.disabled = true;
    status.textContent = options ? 'Saving…' : 'Loading configuration…';
    try {
      const res = await fetch('/api/admin/studio-v2/ai-design', {
        method: options ? 'PUT' : 'GET', cache:'no-store', signal:AbortSignal.timeout(10000),
        headers:{ Authorization:'Bearer ' + localStorage.getItem('adminToken'), 'Content-Type':'application/json' },
        body: options ? JSON.stringify(options) : undefined
      });
      if (!res.ok) throw Error();
      const { settings:s, paidSwitch, access } = await res.json();
      fields.enabled.checked = s.enabled;
      fields.customerLimit.value = s.customerLimit;
      fields.globalLimit.value = s.globalLimit;
      fields.budget.value = (s.budgetCents / 100).toFixed(2);
      status.textContent = (options ? 'Saved. ' : '') +
        (s.suspended ? 'Paused by budget. ' : !s.enabled ? 'Paused by administrator. ' : '') +
        (paidSwitch ? 'Server switch on' : 'Server generation disabled') +
        (access === 'owner' ? ' · Owner trial only' : '') + ' · ' + s.daily + ' of ' + s.globalLimit + ' today.';
      document.getElementById('aiAdminTotals').textContent = [
        s.successful + ' delivered', s.failed + ' failed', s.held + ' on hold',
        money(s.estimatedMicros) + ' estimated including holds', money(s.reserveMicros) + ' reserved per request'
      ].join(' · ');
      const history = document.getElementById('aiAdminHistory');
      history.replaceChildren();
      for (const item of s.history) {
        const row = history.insertRow();
        for (const text of [dates.format(new Date(item.reserved_at)), item.outcome,
            item.owner_trial ? 'Owner trial' : 'Standard', money(item.estimate_micros)]) {
          row.insertCell().textContent = text;
        }
      }
      if (!s.history.length) {
        const cell = history.insertRow().insertCell();
        cell.colSpan = 4;
        cell.textContent = 'No image requests yet.';
      }
      fieldset.disabled = false;
    } catch {
      status.textContent = 'Settings could not be verified. Reopen AI Configuration to refresh before making changes.';
    } finally { loading = false; }
  }
  document.addEventListener('jcn:admin-ai-open', () => request());
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (fieldset.disabled || !form.reportValidity()) return;
    request({ enabled:fields.enabled.checked, customerLimit:fields.customerLimit.valueAsNumber,
      globalLimit:fields.globalLimit.valueAsNumber, budgetCents:Math.round(fields.budget.valueAsNumber * 100) });
  });
})();
