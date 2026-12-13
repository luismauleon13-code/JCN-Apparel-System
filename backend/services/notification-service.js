const { deliveryAllowed } = require("./email-policy");
const { regularPayPalSummary, releaseBalanceSatisfied } = require("./unified-order-policy");

/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   CENTRALIZED NOTIFICATION SERVICE
========================================================== */

const crypto = require("crypto");

module.exports = function createNotificationService({
  supabase,
  transporter,
  siteUrl,
  emailEnv = process.env
}) {

  const NOTIFICATION_TABLE = "jcn_notifications";
  const EMAIL_QUEUE_TABLE = "jcn_email_queue";

  const SITE_URL = String(
    siteUrl || "https://jcn-apparel-system.vercel.app"
  ).replace(/\/+$/, "");

  const VALID_CATEGORIES = new Set([
    "design",
    "order",
    "payment",
    "shipping",
    "announcement",
    "account",
    "inventory",
    "system"
  ]);

  const VALID_STATUSES = new Set([
    "info",
    "success",
    "warning",
    "error"
  ]);


/* ==========================================================
   01. GENERAL HELPERS
========================================================== */

  function escapeHTML(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character]
    );
  }

  function normalizeText(value) {
    return String(value ?? "").trim();
  }

  function isValidEmail(email) {
    return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
      .test(String(email || ""));
  }

  function isUUID(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(String(value || ""));
  }

  function createEventKey(
    eventType,
    recipientType,
    recipientId,
    referenceId,
    version
  ) {

    return crypto
      .createHash("sha256")
      .update(JSON.stringify([
        eventType,
        recipientType,
        recipientId,
        referenceId || "",
        version || ""
      ]))
      .digest("hex");
  }


/* ==========================================================
   02. SAFE ACTION URL
========================================================== */

  function getSafeActionURL(value) {

    if (!value) return null;

    try {

      const url = new URL(value, `${SITE_URL}/`);

      if (
        url.origin !== new URL(SITE_URL).origin ||
        url.username ||
        url.password
      ) {
        return null;
      }

      return url.href;

    } catch {

      return null;
    }
  }


/* ==========================================================
   03. GET CUSTOMER RECIPIENT
========================================================== */

  async function getCustomer(customerId) {

    if (!isUUID(customerId)) {
      throw new Error("Invalid customer ID.");
    }

    const { data, error } = await supabase
      .from("customer_users")
      .select(`
        id,
        username,
        full_name,
        email,
        status
      `)
      .eq("id", customerId)
      .maybeSingle();

    if (error) throw error;

    return data || null;
  }


/* ==========================================================
   04. GET STAFF RECIPIENT
========================================================== */

  async function getStaff(staffId) {

    if (!isUUID(staffId)) {
      throw new Error("Invalid staff ID.");
    }

    const { data, error } = await supabase
      .from("admin_users")
      .select(`
        id,
        username,
        full_name,
        email,
        role,
        status
      `)
      .eq("id", staffId)
      .maybeSingle();

    if (error) throw error;

    return data || null;
  }


/* ==========================================================
   05. PROFESSIONAL JCN EMAIL TEMPLATE
========================================================== */

  function buildEmailTemplate({
    recipientName,
    category,
    title,
    message,
    status,
    actionUrl,
    actionLabel
  }) {

    const statusColors = {
      info: "#b68a24",
      success: "#18824e",
      warning: "#a77b1b",
      error: "#c73e3e"
    };

    const accent =
      statusColors[status] || statusColors.info;

    const safeName = escapeHTML(
      recipientName || "Valued Customer"
    );

    const safeTitle = escapeHTML(title);

    const safeMessage = escapeHTML(message)
      .replace(/\r?\n/g, "<br>");

    const safeCategory = escapeHTML(
      String(category || "Notification").toUpperCase()
    );

    const safeActionUrl = getSafeActionURL(actionUrl);

    const safeActionLabel = escapeHTML(
      actionLabel || "View Details"
    );

    return `
      <!DOCTYPE html>
      <html lang="en">

      <head>

        <meta charset="UTF-8">

        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0"
        >

        <title>${safeTitle}</title>

      </head>

      <body style="
        margin:0;
        padding:24px 12px;
        background:#f1f2f4;
        font-family:Arial,sans-serif;
        color:#252525;
      ">

        <table
          role="presentation"
          width="100%"
          cellspacing="0"
          cellpadding="0"
          style="max-width:580px;margin:auto;"
        >

          <tr>

            <td style="
              padding:30px 20px;
              background:#111111;
              text-align:center;
              border-radius:14px 14px 0 0;
            ">

              <div style="
                width:48px;
                height:48px;
                line-height:48px;
                background:#f4c542;
                color:#111111;
                border-radius:50%;
                font-size:25px;
                font-weight:bold;
                margin:0 auto 14px;
              ">

                J

              </div>

              <h1 style="
                color:#f4c542;
                font-size:24px;
                margin:0;
              ">

                JCN APPAREL

              </h1>

              <p style="
                color:#cccccc;
                font-size:11px;
                letter-spacing:2px;
                margin:8px 0 0;
              ">

                PRINTING SERVICES

              </p>

            </td>

          </tr>

          <tr>

            <td style="
              background:#ffffff;
              padding:30px 25px;
            ">

              <p style="
                color:${accent};
                font-weight:bold;
                font-size:11px;
                letter-spacing:1.2px;
                margin:0 0 12px;
              ">

                ${safeCategory} NOTIFICATION

              </p>

              <h2 style="
                color:#181818;
                font-size:25px;
                line-height:1.4;
                margin:0 0 22px;
              ">

                ${safeTitle}

              </h2>

              <p style="
                font-size:14px;
                line-height:1.8;
              ">

                Hello, ${safeName}!

              </p>

              <div style="
                font-size:14px;
                line-height:1.9;
                color:#555555;
                margin:20px 0;
              ">

                ${safeMessage}

              </div>

              ${
                safeActionUrl
                  ? `
                    <div style="
                      text-align:center;
                      margin:28px 0;
                    ">

                      <a
                        href="${escapeHTML(safeActionUrl)}"
                        style="
                          display:inline-block;
                          padding:14px 28px;
                          background:#f4c542;
                          color:#111111;
                          border-radius:8px;
                          font-size:14px;
                          font-weight:bold;
                          text-decoration:none;
                        "
                      >

                        ${safeActionLabel}

                      </a>

                    </div>
                  `
                  : ""
              }

              <p style="
                font-size:13px;
                line-height:1.8;
                color:#555555;
              ">

                Thank you for choosing
                JCN Apparel Printing Services.

              </p>

            </td>

          </tr>

          <tr>

            <td style="
              background:#111111;
              padding:24px 20px;
              text-align:center;
              border-radius:0 0 14px 14px;
            ">

              <p style="
                color:#f4c542;
                font-size:12px;
                font-weight:bold;
              ">

                JCN APPAREL PRINTING SERVICES

              </p>

              <p style="
                font-size:11px;
                color:#aaaaaa;
                line-height:1.7;
              ">

                This is an automated notification.
                Please visit your JCN account
                for more information.

              </p>

              <a
                href="${escapeHTML(SITE_URL)}"
                style="
                  color:#f4c542;
                  font-size:11px;
                "
              >

                Visit JCN Apparel

              </a>

            </td>

          </tr>

        </table>

      </body>

      </html>
    `;
  }


/* ==========================================================
   06. ADD EMAIL TO DELIVERY QUEUE
========================================================== */

  async function queueEmail({
    notification,
    recipient,
    subject
  }) {

    if (!deliveryAllowed(emailEnv)) return { queued: false, suppressed: true };
    const email = normalizeText(
      recipient.email
    ).toLowerCase();

    if (!isValidEmail(email)) {

      return {
        queued: false,
        reason: "Recipient has no valid email."
      };
    }

    const recipientName =
      recipient.username ||
      recipient.full_name ||
      "JCN User";

    const emailSubject = normalizeText(
      subject || `JCN | ${notification.title}`
    ).replace(/[\r\n]+/g, " ");

    const htmlContent = buildEmailTemplate({
      recipientName,
      category: notification.category,
      title: notification.title,
      message: notification.message,
      status: notification.status,
      actionUrl: notification.action_url,
      actionLabel: notification.action_label
    });

    const textContent = [
      `Hello, ${recipientName}!`,
      notification.title,
      notification.message,
      notification.action_url || "",
      "JCN Apparel Printing Services"
    ].filter(Boolean).join("\n\n");

    const { error } = await supabase
      .from(EMAIL_QUEUE_TABLE)
      .upsert({

        notification_id: notification.id,

        recipient_email: email,

        recipient_name: recipientName,

        subject: emailSubject,

        html_content: htmlContent,

        text_content: textContent,

        status: "pending",

        attempts: 0,

        max_attempts: 3,

        next_attempt_at: new Date().toISOString()

      }, {

        onConflict: "notification_id",

        ignoreDuplicates: true

      });

    if (error) throw error;

    return {
      queued: true
    };
  }


/* ==========================================================
   07. CREATE NOTIFICATION
========================================================== */

  async function createNotification(options = {}) {

    const {

      customerId = null,

      staffId = null,

      category = "system",

      eventType,

      title,

      message,

      referenceId = null,

      referenceType = null,

      actionUrl = null,

      actionLabel = null,

      status = "info",

      version = null,

      metadata = {},

      sendEmail = true,

      emailSubject = null

    } = options;


    /* VALIDATE RECIPIENT */

    if (Boolean(customerId) === Boolean(staffId)) {

      throw new Error(
        "Exactly one notification recipient is required."
      );
    }


    /* VALIDATE CONTENT */

    if (
      !normalizeText(eventType) ||
      !normalizeText(title) ||
      !normalizeText(message)
    ) {

      throw new Error(
        "Event type, title and message are required."
      );
    }

    if (!referenceId && !version) {

      throw new Error(
        "A reference ID or stable event version is required."
      );
    }

    if (referenceId && !isUUID(referenceId)) {

      throw new Error("Invalid reference ID.");
    }

    if (!VALID_CATEGORIES.has(category)) {

      throw new Error("Invalid notification category.");
    }

    if (!VALID_STATUSES.has(status)) {

      throw new Error("Invalid notification status.");
    }


    /* IDENTIFY RECIPIENT */

    const recipientType =
      customerId ? "customer" : "staff";

    const recipientId =
      customerId || staffId;

    const recipient = customerId

      ? await getCustomer(customerId)

      : await getStaff(staffId);

    if (!recipient) {

      throw new Error(
        "Notification recipient not found."
      );
    }


    /* DUPLICATE PROTECTION */

    const eventKey = createEventKey(

      eventType,

      recipientType,

      recipientId,

      referenceId,

      version
    );


    /* PREPARE RECORD */

    const payload = {

      customer_id: customerId,

      staff_id: staffId,

      category,

      event_type: normalizeText(eventType),

      title: normalizeText(title),

      message: normalizeText(message),

      reference_id: referenceId,

      reference_type: referenceType,

      action_url: getSafeActionURL(actionUrl),

      action_label: actionLabel,

      status,

      is_read: false,

      read_at: null,

      event_key: eventKey,

      metadata:
        metadata &&
        typeof metadata === "object" &&
        !Array.isArray(metadata)
          ? metadata
          : {}
    };


    /* SAVE NOTIFICATION */

    const { data, error } = await supabase

      .from(NOTIFICATION_TABLE)

      .upsert(payload, {

        onConflict: "event_key",

        ignoreDuplicates: true

      })

      .select()

      .maybeSingle();

    if (error) throw error;


    /* RETRIEVE EXISTING DUPLICATE RECORD */

    let notification = data;

    if (!notification) {

      const result = await supabase

        .from(NOTIFICATION_TABLE)

        .select("*")

        .eq("event_key", eventKey)

        .single();

      if (result.error) throw result.error;

      notification = result.data;
    }


    /* QUEUE EMAIL */

    let emailQueued = false;

    if (sendEmail) {

      const result = await queueEmail({

        notification,

        recipient,

        subject: emailSubject

      });

      emailQueued = result.queued;
    }

    return {

      success: true,

      notification,

      duplicate: !data,

      emailQueued
    };
  }


/* ==========================================================
   08. CUSTOMER NOTIFICATION HELPER
========================================================== */

  async function notifyCustomer(
    customerId,
    options
  ) {

    return createNotification({

      ...options,

      customerId,

      staffId: null
    });
  }


  // Dedicated receipt for the new regular PayPal policy only.
  // A stable event key and the existing unique queue key prevent duplicate rows.
  async function notifyRegularPayPalReceipt(orderId) {
    if (!isUUID(orderId)) throw new Error("Invalid receipt order ID.");

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (error) throw error;

    const summary = regularPayPalSummary(order);
    if (!order || !isUUID(order.user_id) ||
        summary?.verified !== true || !releaseBalanceSatisfied(order) ||
        !Number.isFinite(Date.parse(order.paypal_started_at)) ||
        !Number.isFinite(Date.parse(order.cashier_verified_at))) {
      throw new Error("Verified regular PayPal payment and cashier verification required.");
    }

    let cashierName = normalizeText(order.cashier_verified_by);
    if (isUUID(cashierName)) {
      const cashier = await getStaff(cashierName);
      cashierName = normalizeText(cashier?.full_name || cashier?.username);
    }
    if (!cashierName) throw new Error("Saved cashier identity is missing.");

    const formatMoney = value => new Intl.NumberFormat("en-PH", {
      style: "currency", currency: "PHP", minimumFractionDigits: 2
    }).format(value);
    const formatDate = value => new Intl.DateTimeFormat("en-PH", {
      dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila"
    }).format(new Date(value));
    const orderNumber = normalizeText(order.order_number) || order.id;
    const message = [
      "Your PayPal payment and order have been verified. Our team will now prepare your order.",
      "",
      `Order number: ${orderNumber}`,
      "Payment method: PayPal (PHP)",
      `Original order value: ${formatMoney(summary.original_amount)}`,
      `PayPal discount: -${formatMoney(summary.discount_amount)}`,
      `Net payable: ${formatMoney(summary.payable_amount)}`,
      `Actual amount paid: ${formatMoney(summary.paid_amount)}`,
      `Remaining balance: ${formatMoney(summary.outstanding_balance)}`,
      "Payment status: Paid",
      `PayPal capture reference: ${order.paypal_capture_id}`,
      `Payment verified: ${formatDate(order.paypal_verified_at)} (PHT)`,
      `Order verified by: ${cashierName}`,
      `Cashier verification: ${formatDate(order.cashier_verified_at)} (PHT)`,
      "",
      "This is a payment acknowledgment, not a tax invoice."
    ].join("\n");

    return notifyCustomer(order.user_id, {
      category: "payment",
      eventType: "regular_paypal_digital_receipt",
      title: "Your JCN Payment Receipt",
      message,
      referenceId: order.id,
      referenceType: "order",
      // Stable across cashier retries; never use current time as the event version.
      version: "regular-paypal-receipt-v1",
      actionUrl: "/customer/html/customer-orders.html",
      actionLabel: "View My Orders",
      status: "success",
      sendEmail: true,
      emailSubject: `JCN Payment Receipt | ${orderNumber}`,
      metadata: {
        pricing_policy: summary.policy,
        original_amount: summary.original_amount,
        discount_amount: summary.discount_amount,
        paid_amount: summary.paid_amount,
        outstanding_balance: summary.outstanding_balance,
        currency: "PHP",
        paypal_capture_id: order.paypal_capture_id,
        cashier_verified_at: order.cashier_verified_at
      }
    });
  }


/* ==========================================================
   09. STAFF NOTIFICATION HELPER
========================================================== */

  async function notifyStaff(
    staffId,
    options
  ) {

    return createNotification({

      ...options,

      staffId,

      customerId: null
    });
  }


/* ==========================================================
   10. NOTIFY ACTIVE STAFF BY ROLE
========================================================== */

  async function notifyStaffByRole(
    role,
    options
  ) {

    const allowedRoles = [

      "admin",

      "graphic_designer",

      "inventory_staff",

      "cashier"
    ];

    if (!allowedRoles.includes(role)) {

      throw new Error("Invalid staff role.");
    }

    const results = [];

    const pageSize = 100;

    for (let offset = 0; ; offset += pageSize) {

      const { data, error } = await supabase

        .from("admin_users")

        .select("id")

        .eq("role", role)

        .eq("status", "active")

        .order("id")

        .range(
          offset,
          offset + pageSize - 1
        );

      if (error) throw error;

      const staffMembers = data || [];

      for (const staff of staffMembers) {

        try {

          const result = await notifyStaff(
            staff.id,
            options
          );

          results.push({

            staffId: staff.id,

            success: true,

            emailQueued: result.emailQueued
          });

        } catch (error) {

          results.push({

            staffId: staff.id,

            success: false,

            error: error.message
          });
        }
      }

      if (staffMembers.length < pageSize) {
        break;
      }
    }

    return results;
  }


/* ==========================================================
   11. BROADCAST ANNOUNCEMENT

   Email is disabled by default until the customer's
   announcement email preference is implemented.
========================================================== */

  async function broadcastAnnouncement(
    announcement,
    { sendEmail = false } = {}
  ) {

    if (!announcement?.id) {

      throw new Error(
        "Announcement ID is required."
      );
    }

    const results = [];

    const pageSize = 100;

    for (let offset = 0; ; offset += pageSize) {

      const { data, error } = await supabase

        .from("customer_users")

        .select("id")

        .eq("status", "active")

        .order("id")

        .range(
          offset,
          offset + pageSize - 1
        );

      if (error) throw error;

      const customers = data || [];

      for (const customer of customers) {

        try {

          const result = await notifyCustomer(

            customer.id,

            {

              category: "announcement",

              eventType: "announcement_published",

              title:
                announcement.title ||
                "New JCN Announcement",

              message:
                announcement.message,

              referenceId:
                announcement.id,

              referenceType:
                "announcement",

              actionUrl:
                "/customer/html/customer-notifications.html",

              actionLabel:
                "View Announcement",

              status: "info",

              sendEmail
            }
          );

          results.push({

            customerId: customer.id,

            success: true,

            emailQueued: result.emailQueued
          });

        } catch (error) {

          results.push({

            customerId: customer.id,

            success: false,

            error: error.message
          });
        }
      }

      if (customers.length < pageSize) {
        break;
      }
    }

    return results;
  }


/* ==========================================================
   12. GET NOTIFICATIONS
========================================================== */

  async function getNotifications({

    recipientType,

    recipientId,

    category = "all",

    unreadOnly = false,

    limit = 30,

    offset = 0

  }) {

    const column =
      getRecipientColumn(recipientType);

    if (!isUUID(recipientId)) {

      throw new Error("Invalid recipient ID.");
    }

    const safeLimit = Math.min(

      100,

      Math.max(
        1,
        Math.floor(Number(limit) || 30)
      )
    );

    const safeOffset = Math.max(

      0,

      Math.floor(Number(offset) || 0)
    );

    let query = supabase

      .from(NOTIFICATION_TABLE)

      .select(`
        id,
        category,
        event_type,
        title,
        message,
        reference_id,
        reference_type,
        action_url,
        action_label,
        status,
        is_read,
        read_at,
        created_at
      `, {

        count: "exact"

      })

      .eq(column, recipientId)

      .order("created_at", {
        ascending: false
      })

      .order("id", {
        ascending: false
      })

      .range(

        safeOffset,

        safeOffset + safeLimit - 1
      );

    if (category !== "all") {

      if (!VALID_CATEGORIES.has(category)) {

        throw new Error(
          "Invalid notification category."
        );
      }

      query = query.eq(
        "category",
        category
      );
    }

    if (unreadOnly) {

      query = query.eq(
        "is_read",
        false
      );
    }

    const { data, error, count } =
      await query;

    if (error) throw error;

    return {

      notifications: data || [],

      total: count || 0,

      limit: safeLimit,

      offset: safeOffset
    };
  }


/* ==========================================================
   13. RECIPIENT COLUMN
========================================================== */

  function getRecipientColumn(type) {

    if (type === "customer") {
      return "customer_id";
    }

    if (type === "staff") {
      return "staff_id";
    }

    throw new Error(
      "Invalid recipient type."
    );
  }


/* ==========================================================
   14. UNREAD NOTIFICATION COUNT
========================================================== */

  async function getUnreadCount(
    recipientType,
    recipientId
  ) {

    const column =
      getRecipientColumn(recipientType);

    if (!isUUID(recipientId)) {

      throw new Error("Invalid recipient ID.");
    }

    const { count, error } = await supabase

      .from(NOTIFICATION_TABLE)

      .select("id", {

        count: "exact",

        head: true

      })

      .eq(column, recipientId)

      .eq("is_read", false);

    if (error) throw error;

    return count || 0;
  }


/* ==========================================================
   15. MARK READ OR UNREAD
========================================================== */

  async function setReadStatus({

    recipientType,

    recipientId,

    notificationId,

    isRead

  }) {

    const column =
      getRecipientColumn(recipientType);

    if (
      !isUUID(recipientId) ||
      !isUUID(notificationId)
    ) {

      throw new Error("Invalid notification ID.");
    }

    if (typeof isRead !== "boolean") {

      throw new Error("Invalid read status.");
    }

    const { data, error } = await supabase

      .from(NOTIFICATION_TABLE)

      .update({

        is_read: isRead,

        read_at: isRead

          ? new Date().toISOString()

          : null
      })

      .eq("id", notificationId)

      .eq(column, recipientId)

      .select("id, is_read, read_at")

      .maybeSingle();

    if (error) throw error;

    return data || null;
  }


/* ==========================================================
   16. MARK ALL AS READ
========================================================== */

  async function markAllAsRead(
    recipientType,
    recipientId
  ) {

    const column =
      getRecipientColumn(recipientType);

    if (!isUUID(recipientId)) {

      throw new Error("Invalid recipient ID.");
    }

    const { error } = await supabase

      .from(NOTIFICATION_TABLE)

      .update({

        is_read: true,

        read_at: new Date().toISOString()

      })

      .eq(column, recipientId)

      .eq("is_read", false);

    if (error) throw error;

    return {

      success: true
    };
  }


/* ==========================================================
   17. PROCESS ONE QUEUED EMAIL

   Conditional update prevents two processors
   from claiming the same pending email.
========================================================== */

  async function processEmail(queueId) {
    if (!deliveryAllowed(emailEnv)) return { processed: false, sent: false, suppressed: true, retryScheduled: false };

    if (!isUUID(queueId)) {

      throw new Error("Invalid email queue ID.");
    }

    if (!transporter) {

      throw new Error(
        "Email transporter is not configured."
      );
    }

    const { data: queued, error: fetchError } =
      await supabase

        .from(EMAIL_QUEUE_TABLE)

        .select("*")

        .eq("id", queueId)

        .maybeSingle();

    if (fetchError) throw fetchError;

    if (!queued) {

      return {
        processed: false
      };
    }

    if (

      !["pending", "failed"].includes(
        queued.status
      ) ||

      queued.attempts >= queued.max_attempts ||

      !queued.next_attempt_at ||

      new Date(queued.next_attempt_at).getTime() >
        Date.now()

    ) {

      return {

        processed: false,

        status: queued.status
      };
    }


    /* CLAIM EMAIL */

    const now =
      new Date().toISOString();

    const { data: claimed, error: claimError } =
      await supabase

        .from(EMAIL_QUEUE_TABLE)

        .update({

          status: "processing",

          attempts: queued.attempts + 1,

          processing_started_at: now,

          last_attempt_at: now

        })

        .eq("id", queueId)

        .eq("status", queued.status)

        .eq("attempts", queued.attempts)

        .select()

        .maybeSingle();

    if (claimError) throw claimError;

    if (!claimed) {

      return {

        processed: false,

        reason: "Already claimed."
      };
    }


    /* SEND EMAIL */

    let mailInfo;

    try {

      mailInfo = await transporter.sendMail({

        from:
          `"JCN Apparel" <${process.env.EMAIL_USER}>`,

        to: {

          name:
            claimed.recipient_name || "",

          address:
            claimed.recipient_email
        },

        subject:
          claimed.subject,

        html:
          claimed.html_content,

        text:
          claimed.text_content
      });

      if (

        Array.isArray(mailInfo.accepted) &&

        mailInfo.accepted.length === 0

      ) {

        throw new Error(
          "Email was not accepted by the mail server."
        );
      }

    } catch (error) {

      const canRetry =

        claimed.attempts <
        claimed.max_attempts;

      const retryDelay =

        Math.min(
          60,
          5 * Math.pow(2, claimed.attempts - 1)
        ) * 60 * 1000;

      const { error: updateError } =
        await supabase

          .from(EMAIL_QUEUE_TABLE)

          .update({

            status: "failed",

            processing_started_at: null,

            last_error:
              String(error.message || "Email failed")
                .slice(0, 500),

            next_attempt_at: canRetry

              ? new Date(
                  Date.now() + retryDelay
                ).toISOString()

              : null
          })

          .eq("id", queueId)

          .eq("status", "processing")

          .eq("attempts", claimed.attempts);

      if (updateError) throw updateError;

      return {

        processed: true,

        sent: false,

        retryScheduled: canRetry
      };
    }


    /* RECORD ACCEPTED EMAIL */

    const { error: successError } =
      await supabase

        .from(EMAIL_QUEUE_TABLE)

        .update({

          status: "sent",

          sent_at:
            new Date().toISOString(),

          processing_started_at: null,

          next_attempt_at: null,

          last_error: null,

          provider_message_id:
            mailInfo.messageId || null

        })

        .eq("id", queueId)

        .eq("status", "processing")

        .eq("attempts", claimed.attempts);

    if (successError) {

      // Do not automatically resend an email
      // that Gmail may already have accepted.

      throw successError;
    }

    return {

      processed: true,

      sent: true
    };
  }


/* ==========================================================
   18. PROCESS PENDING EMAIL QUEUE
========================================================== */

  async function processEmailQueue(limit = 10) {
    if (!deliveryAllowed(emailEnv)) return { processed: 0, sent: 0, failed: 0, skipped: 0, suppressed: true };

    const safeLimit = Math.min(

      25,

      Math.max(
        1,
        Math.floor(Number(limit) || 10)
      )
    );

    const { data, error } = await supabase

      .from(EMAIL_QUEUE_TABLE)

      .select("id, attempts, max_attempts")

      .in("status", [
        "pending",
        "failed"
      ])

      .lte(
        "next_attempt_at",
        new Date().toISOString()
      )

      .order("created_at", {

        ascending: true

      })

      .limit(safeLimit);

    if (error) throw error;

    const summary = {

      processed: 0,

      sent: 0,

      failed: 0,

      skipped: 0
    };

    for (const email of data || []) {

      if (email.attempts >= email.max_attempts) {

        summary.skipped++;

        continue;
      }

      try {

        const result =
          await processEmail(email.id);

        if (!result.processed) {

          summary.skipped++;

          continue;
        }

        summary.processed++;

        if (result.sent) {

          summary.sent++;

        } else {

          summary.failed++;
        }

      } catch (error) {

        summary.failed++;

        console.error(
          "JCN EMAIL QUEUE ERROR:",
          email.id,
          error.message
        );
      }
    }

    return summary;
  }


/* ==========================================================
   19. SAFE NOTIFICATION WRAPPER

   Notification failure should not return a false
   failure for an already committed transaction.
========================================================== */

  async function safely(task) {

    try {

      return await task();

    } catch (error) {

      console.error(
        "JCN NOTIFICATION ERROR:",
        error.message
      );

      return {

        success: false,

        message:
          "Unable to create notification."
      };
    }
  }


/* ==========================================================
   20. EXPORT NOTIFICATION SERVICE
========================================================== */

  return {

    createNotification,

    notifyCustomer,

    notifyRegularPayPalReceipt,

    notifyStaff,

    notifyStaffByRole,

    broadcastAnnouncement,

    getNotifications,

    getUnreadCount,

    setReadStatus,

    markAllAsRead,

    queueEmail,

    processEmail,

    processEmailQueue,

    buildEmailTemplate,

    safely
  };

};
