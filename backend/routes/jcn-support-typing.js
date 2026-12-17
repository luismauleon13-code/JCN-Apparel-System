'use strict';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = new Set(['admin','cashier','inventory_staff','graphic_designer']);
const fail = (res,status,code) => res.status(status).json({success:false,code});
function createTypingRouter({express,supabase,verifyCustomerToken,verifyStaffToken}) {
  const router = express.Router();
  const parse = express.json({limit:'1kb',strict:true});
  function handler(side, write) {
    return async (req,res) => {
      res.set('Cache-Control','no-store');
      const actor = side === 'customer' ? req.customer : req.staff;
      if (!actor || actor.status !== 'active' || (side === 'customer' ? actor.role !== 'customer' : !ROLES.has(actor.role))) return fail(res,403,'FORBIDDEN');
      const id = typeof actor.id === 'string' || Number.isSafeInteger(actor.id) ? String(actor.id) : '';
      if (!id.trim() || id.length > 128 || /[\x00-\x1f\x7f]/.test(id)) return fail(res,403,'FORBIDDEN');
      const session = side === 'staff' ? actor.presence_session_id : null;
      if (side === 'staff' && (typeof session !== 'string' || !UUID.test(session))) return fail(res,409,'SESSION_REQUIRED');
      if (!UUID.test(req.params.id || '') || Object.keys(req.query || {}).length) return fail(res,400,'INVALID_INPUT');
      if (write && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length !== 1 || typeof req.body.typing !== 'boolean')) return fail(res,400,'INVALID_INPUT');
      try {
        const result = await supabase.rpc('jcn_support_typing_v1',{
          p_conversation_id:req.params.id.toLowerCase(),p_side:side,p_actor_id:id,
          p_session_id:session === null ? null : session.toLowerCase(),p_typing:write ? req.body.typing : null
        }).abortSignal(AbortSignal.timeout(3000));
        if (result.error) return fail(res,503,'SUPPORT_UNAVAILABLE');
        if (result.data === null) return fail(res,404,'NOT_FOUND');
        if (typeof result.data?.peerTyping !== 'boolean') return fail(res,503,'SUPPORT_UNAVAILABLE');
        return res.status(200).json({success:true,data:{peerTyping:result.data.peerTyping}});
      } catch { return fail(res,503,'SUPPORT_UNAVAILABLE'); }
    };
  }
  function parseError(error,req,res,next) {
    if (res.headersSent) return next(error);
    res.set('Cache-Control','no-store');
    return fail(res,error?.type === 'entity.too.large' ? 413 : error?.type === 'entity.parse.failed' ? 400 : 503,error?.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : error?.type === 'entity.parse.failed' ? 'INVALID_INPUT' : 'SUPPORT_UNAVAILABLE');
  }
  for (const [side,auth] of [['customer',verifyCustomerToken],['staff',verifyStaffToken]]) {
    const base = '/api/'+side+'/support/conversations/:id/typing';
    router.get(base,auth,handler(side,false),parseError);
    router.post(base,auth,parse,handler(side,true),parseError);
  }
  return router;
}
module.exports = {createTypingRouter};
