(function (root, factory) {

  "use strict";

  const api = factory(root);

  if (
    typeof module === "object" &&
    module.exports
  ) {

    module.exports = api;

  } else {

    root.JCNSmartSupportClient = api;
  }

})(
  typeof globalThis !== "undefined"
    ? globalThis
    : window,

  function (root) {

    "use strict";

    const BASE =
      "/api/customer/support/conversations";

    const UUID =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const STATES = new Set([

      "ai",

      "waiting",

      "human",

      "resolved"
    ]);

    const SENDERS = new Set([

      "customer",

      "ai",

      "agent",

      "system"
    ]);

    const PAGE_SIZE = 50;
    const MAX_MESSAGES = 500;


    class SupportSyncError extends Error {

      constructor(code, status = 0) {

        super(code);

        this.name = "SupportSyncError";

        this.code = code;

        this.status = status;
      }
    }


    function fail(code, status = 0) {

      return new SupportSyncError(
        code,
        status
      );
    }


    function uuid(value) {

      if (
        typeof value !== "string" ||
        !UUID.test(value)
      ) {

        throw fail("INVALID_RESPONSE");
      }

      return value.toLowerCase();
    }


    function nullableUuid(value) {

      return value === null
        ? null
        : uuid(value);
    }


    function version(value) {

      if (
        !Number.isSafeInteger(value) ||
        value < 0
      ) {

        throw fail("INVALID_RESPONSE");
      }

      return value;
    }


    function state(value) {

      if (!STATES.has(value)) {

        throw fail("INVALID_RESPONSE");
      }

      return value;
    }


    function readIdentity(readSession) {

      const current = readSession();

      if (
        !current ||
        (
          typeof current.id !== "string" &&
          !Number.isSafeInteger(current.id)
        ) ||
        !String(current.id).trim() ||
        typeof current.token !== "string" ||
        !current.token.trim()
      ) {

        throw fail("SESSION_REQUIRED");
      }

      return {

        id: String(current.id),

        token: current.token
      };
    }


function normalizeDesignConcept(value) {

  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.placement !== "front"
  ) {
    return null;
  }

  const result = {};

  for (const [key, max] of [

    ["title", 60],

    ["text", 40],

    ["description", 240]

  ]) {

    if (typeof value[key] !== "string") {
      return null;
    }

    const text = value[key].trim();

    const length = Array.from(text).length;

    if (
      length < 1 ||
      length > max ||
      /[<>{}\u0000-\u001f\u007f]/.test(text) ||
      /https?:\/\/|javascript:|data:/i.test(text)
    ) {
      return null;
    }

    result[key] = text;
  }

  return Object.freeze({
    ...result,
    placement: "front"
  });
}

    function normalizeMessage(row) {

      if (
        !row ||
        !SENDERS.has(row.senderType) ||
        typeof row.content !== "string" ||
        !row.content.trim() ||
        typeof row.createdAt !== "string" ||
        !Number.isFinite(
          Date.parse(row.createdAt)
        )
      ) {

        throw fail("INVALID_RESPONSE");
      }

      const maximum =
        row.senderType === "customer"
          ? 600
          : 6000;

      if (
        Array.from(row.content).length > maximum
      ) {

        throw fail("INVALID_RESPONSE");
      }

      const designConcept =
        row.senderType === "ai"
          ? normalizeDesignConcept(
              row.designConcept
            )
          : null;

      return Object.freeze({

        ...(designConcept
          ? { designConcept }
          : {}),

        id: uuid(row.id),

        senderType: row.senderType,

        ...(row.senderType === "agent" &&
          typeof row.staffDisplayName === "string" &&
          row.staffDisplayName.length > 0 &&
          row.staffDisplayName.length <= 40 &&
          /^[\p{L}\p{M}.'?-]+$/u.test(row.staffDisplayName) &&
          ["admin", "cashier", "inventory_staff", "graphic_designer"]
            .includes(row.staffRole)
          ? {
              staffDisplayName: row.staffDisplayName,
              staffRole: row.staffRole
            }
          : {}),

        content: row.content,

        createdAt: row.createdAt,

        replyToId:
          nullableUuid(row.replyToId),

        clientMessageId:
          nullableUuid(row.clientMessageId)
      });
    }


    function create(options = {}) {

      const {

        readSession,

        fetchImpl =
          root.fetch?.bind(root),

        randomUUID =
          root.crypto?.randomUUID?.bind(
            root.crypto
          ),

        onChange = () => {},

        pollMs = 3000,

        requestTimeoutMs = 10000

      } = options;

      if (
        typeof readSession !== "function" ||
        typeof fetchImpl !== "function" ||
        typeof randomUUID !== "function" ||
        typeof onChange !== "function" ||
        !Number.isInteger(pollMs) ||
        pollMs < 1000 ||
        pollMs > 60000 ||
        !Number.isInteger(requestTimeoutMs) ||
        requestTimeoutMs < 100 ||
        requestTimeoutMs > 30000
      ) {

        throw new TypeError(
          "Invalid Smart Support client configuration."
        );
      }

      const identity =
        readIdentity(readSession);

      let conversation = null;

      // API history is newest first.
      let messages = [];

      let nextBeforeMessageId = null;
      let pending = null;

      let busy = false;
      let disposed = false;
      let polling = false;

      let timer = null;
      let controller = null;

      let lastError = null;
      let historyReset = false;


      function view() {

        return {

          conversation:
            conversation
              ? { ...conversation }
              : null,

          messages:
            messages.map(
              row => ({ ...row })
            ),

          nextBeforeMessageId,

          pending:
            pending
              ? {
                  content: pending.content,

                  clientMessageId:
                    pending.clientMessageId
                }
              : null,

          busy,

          polling,

          disposed,

          lastError,

          historyReset
        };
      }


      function publish() {

        try {

          onChange(view());

        } catch {

          // UI callback failures must not
          // interrupt message persistence.
        }
      }


      function pause() {

        polling = false;

        if (timer !== null) {

          root.clearTimeout(timer);

          timer = null;
        }
      }


      function invalidate(code) {

        if (disposed) return;

        disposed = true;

        pause();

        controller?.abort();

        conversation = null;

        messages = [];

        nextBeforeMessageId = null;

        pending = null;

        lastError = code;

        historyReset = false;

        publish();
      }


      function assertSession() {

        if (disposed) {

          throw fail("CLIENT_DISPOSED");
        }

        let current;

        try {

          current =
            readIdentity(readSession);

        } catch {

          invalidate("SESSION_CHANGED");

          throw fail("SESSION_CHANGED");
        }

        if (
          current.id !== identity.id ||
          current.token !== identity.token
        ) {

          invalidate("SESSION_CHANGED");

          throw fail("SESSION_CHANGED");
        }
      }


      function snapshot() {

        if (!disposed) {

          try {

            assertSession();

          } catch {}
        }

        return view();
      }


      async function request(
        url,
        method = "GET",
        body
      ) {

        assertSession();

        const activeController =
          new AbortController();

        controller = activeController;

        const timeout = root.setTimeout(

          () => activeController.abort(),

          requestTimeoutMs
        );

        try {

          const headers = {

            Authorization:
              "Bearer " + identity.token,

            Accept: "application/json"
          };

          if (body !== undefined) {

            headers["Content-Type"] =
              "application/json";
          }

          const response = await fetchImpl(

            url,

            {

              method,

              headers,

              cache: "no-store",

              credentials: "same-origin",

              redirect: "error",

              signal:
                activeController.signal,

              body:
                body === undefined
                  ? undefined
                  : JSON.stringify(body)
            }
          );

          assertSession();

          if (activeController.signal.aborted) {

            throw fail("REQUEST_TIMEOUT");
          }

          if (!response.ok) {

            throw fail(
              "HTTP_" + response.status,
              response.status
            );
          }

          const json = await response.json();

          assertSession();

          if (activeController.signal.aborted) {

            throw fail("REQUEST_TIMEOUT");
          }

          if (
            !json ||
            json.success !== true ||
            !json.data ||
            typeof json.data !== "object" ||
            Array.isArray(json.data)
          ) {

            throw fail("INVALID_RESPONSE");
          }

          return json.data;

        } catch (error) {

          assertSession();

          if (error instanceof SupportSyncError) {

            throw error;
          }

          if (activeController.signal.aborted) {

            throw fail("REQUEST_TIMEOUT");
          }

          throw fail("CONNECTION_ERROR");

        } finally {

          root.clearTimeout(timeout);

          if (controller === activeController) {

            controller = null;
          }
        }
      }


      function schedule(delay = pollMs) {

        if (
          disposed ||
          !polling ||
          busy ||
          timer !== null
        ) {

          return;
        }

        timer = root.setTimeout(

          async () => {

            timer = null;

            if (!polling || disposed) return;

            try {

              await refresh();

            } catch {

              // Error is exposed through
              // the sanitized client state.

            } finally {

              schedule();
            }
          },

          delay
        );
      }


      async function exclusive(action) {

        assertSession();

        if (busy) {

          throw fail("BUSY");
        }

        busy = true;

        lastError = null;

        publish();

        try {

          const result = await action();

          assertSession();

          return result;

        } catch (error) {

          if (!disposed) {

            lastError =
              error instanceof SupportSyncError
                ? error.code
                : "CONNECTION_ERROR";

            if (
              error.status === 401 ||
              error.status === 403
            ) {

              invalidate("SESSION_REQUIRED");
            }
          }

          throw error;

        } finally {

          busy = false;

          publish();

          schedule();
        }
      }


      async function openConversation(
        previousId = null
      ) {

        const data = await request(

          BASE + "/open",

          "POST",

          {}
        );

        const next = {

          conversationId:
            uuid(data.conversationId),

          version:
            version(data.version),

          state:
            state(data.state)
        };

        if (
          next.state === "resolved" ||
          next.conversationId === previousId
        ) {

          throw fail("INVALID_RESPONSE");
        }

        conversation = next;

        messages = [];

        nextBeforeMessageId = null;

        historyReset = false;
      }


      async function readPage(
        beforeMessageId = null
      ) {

        const id =
          conversation.conversationId;

        const query = new URLSearchParams({

          limit: String(PAGE_SIZE)
        });

        if (beforeMessageId) {

          query.set(

            "beforeMessageId",

            beforeMessageId
          );
        }

        const data = await request(

          BASE + "/" + id + "/messages?" +
            query.toString()
        );

        if (
          uuid(data.conversationId) !== id ||
          !Array.isArray(data.messages) ||
          data.messages.length > PAGE_SIZE
        ) {

          throw fail("INVALID_RESPONSE");
        }

        const rows =
          data.messages.map(normalizeMessage);

        const seen = new Set();

        for (const row of rows) {

          if (
            seen.has(row.id) ||
            row.id === beforeMessageId
          ) {

            throw fail("INVALID_RESPONSE");
          }

          seen.add(row.id);
        }

        const cursor =
          nullableUuid(
            data.nextBeforeMessageId
          );

        if (
          cursor !== null &&
          (
            rows.length !== PAGE_SIZE ||
            rows.at(-1)?.id !== cursor
          )
        ) {

          throw fail("INVALID_RESPONSE");
        }

        const incomingVersion =
          version(data.version);

        if (
          incomingVersion <
            conversation.version
        ) {

          throw fail("STALE_RESPONSE");
        }

        return {

          rows,

          cursor,

          version: incomingVersion,

          staffAvailability: ["available", "unavailable", "offline", "ai_only"]
            .includes(data.staffAvailability) ? data.staffAvailability : null,

          state: state(data.state)
        };
      }


      function capHistory(rows, cursor) {

        if (rows.length > MAX_MESSAGES) {

          messages =
            rows.slice(0, MAX_MESSAGES);

          nextBeforeMessageId =
            messages.at(-1).id;

        } else {

          messages = rows;

          nextBeforeMessageId = cursor;
        }
      }


      async function readLatest() {

        const page = await readPage();

        const incomingIds = new Set(
          page.rows.map(row => row.id)
        );

        const overlap = messages.some(

          row => incomingIds.has(row.id)
        );

        historyReset = false;

        if (
          messages.length &&
          overlap
        ) {

          const remaining = messages.filter(

            row => !incomingIds.has(row.id)
          );

          capHistory(

            [...page.rows, ...remaining],

            nextBeforeMessageId
          );

        } else {

          // If more than one page arrived since
          // the last refresh, reset to a known
          // latest window. Older pages remain
          // retrievable from the database.

          historyReset =
            messages.length > 0 &&
            !overlap;

          capHistory(

            page.rows,

            page.cursor
          );
        }

        conversation = {

          ...conversation,

          version: page.version,

          state: page.state
        };

        if (page.staffAvailability) {
          conversation.staffAvailability = page.staffAvailability;
        } else {
          delete conversation.staffAvailability;
        }

        // A previous send may have succeeded
        // even if its HTTP response was lost.

        if (
          pending &&
          messages.some(

            row =>

              row.senderType === "customer" &&

              row.clientMessageId ===
                pending.clientMessageId &&

              row.content === pending.content
          )
        ) {

          pending = null;
        }

        if (conversation.state === "resolved") {

          pause();
        }
      }


      async function refresh() {

        return exclusive(async () => {

          if (!conversation) {

            await openConversation();
          }

          await readLatest();

          return view();
        });
      }


      async function loadOlder() {

        return exclusive(async () => {

          if (
            !conversation ||
            !nextBeforeMessageId
          ) {

            return view();
          }

          if (messages.length >= MAX_MESSAGES) {

            throw fail("HISTORY_WINDOW_LIMIT");
          }

          const page = await readPage(
            nextBeforeMessageId
          );

          // Prevent mixing history snapshots
          // if new messages arrived mid-pagination.

          if (
            page.version !==
              conversation.version ||
            page.state !== conversation.state
          ) {

            throw fail("HISTORY_CHANGED");
          }

          const seen = new Set(
            messages.map(row => row.id)
          );

          if (
            page.rows.some(
              row => seen.has(row.id)
            )
          ) {

            throw fail("INVALID_RESPONSE");
          }

          capHistory(

            [...messages, ...page.rows],

            page.cursor
          );

          return view();
        });
      }


      async function send(content) {

        return exclusive(async () => {

          if (
            typeof content !== "string" ||
            !content.trim() ||
            content.trim().length > 600 ||
            content.includes("\u0000")
          ) {

            throw fail("INVALID_MESSAGE");
          }

          content = content.trim();

          if (
            pending &&
            pending.content !== content
          ) {

            throw fail("PENDING_MESSAGE");
          }

          if (!conversation) {

            await openConversation();
          }

          if (
            conversation.state === "resolved" &&
            !pending
          ) {

            throw fail(
              "CONVERSATION_RESOLVED"
            );
          }

          if (!pending) {

            pending = {

              conversationId:
                conversation.conversationId,

              clientMessageId:
                uuid(randomUUID()),

              content
            };
          }

          const currentPending = pending;

          publish();

          const data = await request(

            BASE + "/" +
              currentPending.conversationId +
              "/messages",

            "POST",

            {

              content:
                currentPending.content,

              clientMessageId:
                currentPending.clientMessageId
            }
          );

          if (
            uuid(data.conversationId) !==
              currentPending.conversationId ||

            uuid(data.clientMessageId) !==
              currentPending.clientMessageId ||

            typeof data.duplicate !== "boolean"
          ) {

            throw fail("INVALID_RESPONSE");
          }

          const result = {

            conversationId:
              uuid(data.conversationId),

            messageId:
              uuid(data.messageId),

            clientMessageId:
              uuid(data.clientMessageId),

            duplicate: data.duplicate
          };

          const newVersion =
            version(data.version);

          if (
            newVersion < conversation.version
          ) {

            throw fail("STALE_RESPONSE");
          }

          conversation = {

            ...conversation,

            version: newVersion,

            state: state(data.state)
          };

          // Persistence has been acknowledged.
          // A failed history read must not cause
          // the customer to send the same message
          // using a fresh retry key.

          pending = null;

          let synchronized = true;

          try {

            await readLatest();

          } catch (error) {

            if (disposed) throw error;

            synchronized = false;

            lastError =
              error instanceof SupportSyncError
                ? error.code
                : "CONNECTION_ERROR";

            if (
              error.status === 401 ||
              error.status === 403
            ) {

              invalidate("SESSION_REQUIRED");

              throw error;
            }
          }

          return {

            ...result,

            synchronized
          };
        });
      }


      async function retryPending() {

        assertSession();

        if (!pending) {

          throw fail("NO_PENDING_MESSAGE");
        }

        return send(pending.content);
      }


      async function newConversation() {

        return exclusive(async () => {

          if (pending) {

            throw fail("PENDING_MESSAGE");
          }

          if (
            conversation &&
            conversation.state !== "resolved"
          ) {

            throw fail(
              "CONVERSATION_ALREADY_OPEN"
            );
          }

          const previousId =
            conversation?.conversationId ??
            null;

          await openConversation(previousId);

          await readLatest();

          return view();
        });
      }


      function startPolling() {

        assertSession();

        if (
          conversation?.state === "resolved"
        ) {

          return;
        }

        if (polling) return;

        polling = true;

        publish();

        schedule(0);
      }


      function stopPolling() {

        pause();

        publish();
      }


      function dispose() {

        invalidate("CLIENT_DISPOSED");
      }


      return Object.freeze({

        snapshot,

        refresh,

        loadOlder,

        send,

        retryPending,

        newConversation,

        startPolling,

        stopPolling,

        dispose
      });
    }


    return Object.freeze({

      create,

      SupportSyncError
    });
  }
);
