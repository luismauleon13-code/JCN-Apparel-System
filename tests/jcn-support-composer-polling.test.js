"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mount } = require("../customer/js/jcn-smart-support-ui");
function fixture() {
  class Element {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.events = {};
      this.value = ""; this.disabled = false; this.readOnly = false;
      this.scrollHeight = 0; this.scrollTop = 0; this.clientHeight = 100;
    }
    setAttribute() {}
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(name, fn) { this.events[name] = fn; }
    removeEventListener() {}
    focus() { doc.activeElement = this; }
    remove() {}
  }
  const doc = { createElement: tag => new Element(tag), getElementById: () => null,
    body: null, addEventListener() {}, removeEventListener() {} };
  doc.body = new Element("body");
  const state = { conversation: {conversationId: "chat", state: "ai"},
    messages: [], pending: null, busy: false, disposed: false, lastError: null,
    nextBeforeMessageId: null };
  let publish, resolveSend, rejectSend;
  const ui = mount({doc, eventTarget: {}, readSession: () => ({id: "customer", token: "test"}),
    createClient: ({onChange}) => { publish = onChange; return {
      snapshot: () => ({...state}), startPolling() {}, stopPolling() {}, dispose() {},
      send() { return new Promise((resolve, reject) => {resolveSend=resolve; rejectSend=reject;}); }
    }; }});
  function find(node, id) { if (node.id === id) return node; for (const child of node.children) {
    const found = find(child,id); if (found) return found;
  } }
  const input = find(doc.body,"jcnSSInput"), send = find(doc.body,"jcnSSSend"), form = find(doc.body,"jcnSSForm");
  ui.open();
  return {input, send, form, doc, state, update(delta) {Object.assign(state,delta); publish({...state});},
    finish() {resolveSend();}, fail() {rejectSend(new Error("test failure"));}};
}
test("background polling leaves composer editable, focused and draft unchanged", () => {
  const f=fixture(); f.input.value="ca"; f.input.selectionStart=2; f.input.selectionEnd=2;
  for (let i=0;i<4;i++) {
    f.update({busy:true}); assert.equal(f.input.disabled,false); assert.equal(f.input.readOnly,false);
    assert.equal(f.send.disabled,true); assert.equal(f.doc.activeElement,f.input);
    f.update({busy:false}); assert.equal(f.send.disabled,false);
  }
  assert.equal(f.input.value,"ca"); assert.equal(f.input.selectionStart,2); assert.equal(f.input.selectionEnd,2);
});
test("pending messages remain locked for sending without disabling the composer", () => {
  const f=fixture(); f.update({busy:true,pending:{content:"hello"}});
  assert.equal(f.input.disabled,false); assert.equal(f.input.readOnly,true); assert.equal(f.send.disabled,true);
  f.update({busy:false,pending:null}); assert.equal(f.input.readOnly,false); assert.equal(f.send.disabled,false);
});
test("resolved conversation still blocks composer and send", () => {
  const f=fixture(); f.update({conversation:{conversationId:"chat",state:"resolved"}});
  assert.equal(f.input.disabled,true); assert.equal(f.send.disabled,true); assert.equal(f.form.hidden,true);
});
test("successful send clears submitted text but not a newer draft", async () => {
  const f=fixture(); f.input.value="first"; const task=f.form.events.submit({preventDefault(){}});
  f.input.value="second"; f.finish(); await task; assert.equal(f.input.value,"second");
  const next=f.form.events.submit({preventDefault(){}}); f.finish(); await next; assert.equal(f.input.value,"");
});
test("failed pending send preserves newer draft", async () => {
  const f=fixture(); f.input.value="first"; const task=f.form.events.submit({preventDefault(){}});
  f.input.value="second"; f.update({pending:{content:"first"}}); f.fail(); await task;
  assert.equal(f.input.value,"second"); assert.equal(f.send.disabled,true);
});
