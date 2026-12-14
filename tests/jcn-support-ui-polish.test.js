"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { awaitingAiReply } = require("../customer/js/jcn-smart-support-ui");
const customer = { id: "customer-1", senderType: "customer" };
const base = { conversation: { state: "ai" }, messages: [customer], pending: null, disposed: false, lastError: null };
test("confirmed unanswered customer message exposes queued AI response", () => {
  assert.equal(awaitingAiReply(base), true);
});
test("response and non-AI states do not show AI waiting indicator", () => {
  assert.equal(awaitingAiReply({...base, messages: [{senderType:"ai",replyToId:customer.id},customer]}), false);
  for(const state of ["human","waiting","resolved"]) assert.equal(awaitingAiReply({...base,conversation:{state}}),false);
});
test("pending sends, errors, ended sessions and empty histories suppress indicator", () => {
  for(const extra of [{pending:{}},{lastError:"HTTP_503"},{disposed:true},{messages:[]},{conversation:null}]) assert.equal(awaitingAiReply({...base,...extra}),false);
});
test("linked response suppresses indication even when the customer row sorts first", () => {
  assert.equal(awaitingAiReply({...base,messages:[customer,{senderType:"agent",replyToId:customer.id}]}),false);
});
