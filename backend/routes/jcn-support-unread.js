'use strict';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = new Set(['admin','cashier','inventory_staff','graphic_designer']);
const fail = (res,status,code) => res.status(status).json({success:false,code});
function createUnreadRouter({express,supabase,verifyCustomerToken,verifyStaffToken}) {
  const router = express.Router();
  const parse = express.json({limit:'6kb',strict:true});
  function handler(side,write) {
    return async (req,res) => {
      res.set('Cache-Control','no-store');
      const actor = side === 'customer' ? req.customer : req.staff;
      if (!actor || actor.status !== 'active' || (side === 'customer' ? actor.role !== 'customer' : !ROLES.has(actor.role))) return fail(res,403,'FORBIDDEN');
      const id = typeof actor.id === 'string' || Number.isSafeInteger(actor.id) ? String(actor.id) : '';
      if (!id.trim() || id.length > 128 || /[\x00-\x1f\x7f]/.test(id)) return fail(res,403,'FORBIDDEN');
      const session = side === 'staff' ? actor.presence_session_id : null;
      if (side === 'staff' && (typeof session !== 'string' || !UUID.test(session))) return fail(res,409,'SESSION_REQUIRED');
      if (!UUID.test(req.params.id || '') || Object.keys(req.query || {}).length) return fail(res,400,'INVALID_INPUT');
      let seen = null;
      if (write) {
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Array.isArray(body.seenIds) || body.seenIds.length < 1 || body.seenIds.length > 100 || body.seenIds.some(x=>typeof x !== 'string' || !UUID.test(x))) return fail(res,400,'INVALID_INPUT');
        seen = [...new Set(body.seenIds.map(x=>x.toLowerCase()))];
      }
      try {
        const result = await supabase.rpc('jcn_support_unread_v1',{
          p_conversation_id:req.params.id.toLowerCase(),p_side:side,p_actor_id:id,
          p_session_id:session === null ? null : session.toLowerCase(),p_seen_ids:seen
        }).abortSignal(AbortSignal.timeout(5000));
        if (result.error) return fail(res,503,'SUPPORT_UNAVAILABLE');
        if (result.data === null) return fail(res,404,'NOT_FOUND');
        const count = result.data?.unreadCount;
        if (!Number.isSafeInteger(count) || count < 0) return fail(res,503,'SUPPORT_UNAVAILABLE');
        return res.status(200).json({success:true,data:{unreadCount:count}});
      } catch { return fail(res,503,'SUPPORT_UNAVAILABLE'); }
    };
  }
  function parseError(error,req,res,next) {
    if (res.headersSent) return next(error);
    res.set('Cache-Control','no-store');
    return fail(res,error?.type === 'entity.too.large' ? 413 : error?.type === 'entity.parse.failed' ? 400 : 503,error?.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : error?.type === 'entity.parse.failed' ? 'INVALID_INPUT' : 'SUPPORT_UNAVAILABLE');
  }
  for (const [side,auth] of [['customer',verifyCustomerToken],['staff',verifyStaffToken]]) {
    const base = '/api/'+side+'/support/conversations/:id/unread';
    router.get(base,auth,handler(side,false),parseError);
    router.post(base,auth,parse,handler(side,true),parseError);
  }
  return router;
}
module.exports = {createUnreadRouter};
