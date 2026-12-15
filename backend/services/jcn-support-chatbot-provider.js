"use strict";

function unavailable() {
  return new Error(
    "JCN chatbot response is unavailable."
  );
}

function normalizeMetadata(raw = {}) {

  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    throw unavailable();
  }

  const metadata = {};

  // Only expected public chatbot fields.
  // Never persist the complete provider response.

  for (const key of [
    "mode",
    "category",
    "design_source"
  ]) {

    if (raw[key] === undefined ||
        raw[key] === null) {
      continue;
    }

    if (
      typeof raw[key] !== "string" ||
      !raw[key].trim() ||
      raw[key].length > 128 ||
      raw[key].includes("\u0000")
    ) {
      throw unavailable();
    }

    metadata[key] = raw[key];
  }

  if (
    raw.design_concept !== undefined &&
    raw.design_concept !== null
  ) {

    if (
      typeof raw.design_concept !== "object" ||
      Array.isArray(raw.design_concept)
    ) {
      throw unavailable();
    }

    try {

      const serialized = JSON.stringify(
        raw.design_concept
      );

      if (
        typeof serialized !== "string" ||
        Buffer.byteLength(serialized, "utf8") > 16384
      ) {
        throw unavailable();
      }

      metadata.design_concept =
        JSON.parse(serialized);

      if (
        !metadata.design_concept ||
        typeof metadata.design_concept !== "object" ||
        Array.isArray(metadata.design_concept)
      ) {
        throw unavailable();
      }

    } catch {
      throw unavailable();
    }
  }

  return metadata;
}


function createChatbotProvider(handler) {

  if (typeof handler !== "function") {
    throw new TypeError(
      "Existing JCN chatbot handler required."
    );
  }

  return async function generateReply(input) {

    try {

      if (
        !input ||
        typeof input.message !== "string" ||
        !input.message.trim() ||
        input.message.trim().length > 600 ||
        input.message.includes("\u0000") ||
        typeof input.customerId !== "string" ||
        !input.customerId.trim() ||
        input.customerId.length > 128 ||
        /[\u0000-\u001f\u007f]/.test(input.customerId) ||
        !Array.isArray(input.history) ||
        input.history.length > 10
      ) {
        throw unavailable();
      }

      if (input.signal?.aborted) {
        throw unavailable();
      }

      const history = input.history.map(item => {

        if (
          !item ||
          !["customer", "agent", "ai"]
            .includes(item.senderType) ||
          typeof item.content !== "string" ||
          !item.content.trim() ||
          item.content.length > 12000
        ) {
          throw unavailable();
        }

        return {

          role: item.senderType === "customer"
            ? "user"
            : "assistant",

          content: item.content
        };
      });

      // This identity is supplied by the
      // server-side verified conversation context.
      //
      // Never invoke this provider with raw
      // browser-submitted identity fields.

      const req = {

        signal: input.signal,

        body: {

          message: input.message.trim(),
          history
        },

        customer: {

          id: input.customerId
        }
      };

      let statusCode = 200;
      let response;
      let sent = false;

      // Minimal response adapter for the existing
      // chatbot handler. No network HTTP request.

      const res = {

        set() {
          return this;
        },

        status(value) {

          statusCode = value;

          return this;
        },

        json(value) {

          if (sent) {
            throw unavailable();
          }

          sent = true;
          response = value;

          return this;
        }
      };

      await handler(req, res);

      if (
        input.signal?.aborted ||
        !sent ||
        statusCode < 200 ||
        statusCode >= 300 ||
        !response ||
        response.success !== true
      ) {
        throw unavailable();
      }

      const reply = response.reply;

      if (
        typeof reply !== "string" ||
        !reply.trim() ||
        reply.trim().length > 6000 ||
        reply.includes("\u0000")
      ) {
        throw unavailable();
      }

      return {

        reply: reply.trim(),

        metadata: normalizeMetadata(response)
      };

    } catch {

      // Do not disclose raw database or provider
      // errors to the customer or worker summary.

      throw unavailable();
    }
  };
}


function createSupportChatbotDispatch(
  supabase,
  handler,
  options = {}
) {

  const {
    createDispatchService
  } = require("./jcn-support-dispatch");

  return createDispatchService(

    supabase,

    {

      generateReply:
        createChatbotProvider(handler),

      trustedCustomerProvider: true,

      clock:
        options.clock ?? Date.now,

      providerTimeoutMs:
        options.providerTimeoutMs ?? 20000
    }
  );
}

module.exports = {

  createChatbotProvider,

  createSupportChatbotDispatch,

  normalizeMetadata
};
