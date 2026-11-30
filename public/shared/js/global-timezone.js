/* =====================================================
   JCN GLOBAL TIMEZONE SYSTEM
   PHILIPPINE STANDARD TIME
===================================================== */

(() => {

  const TIMEZONE = "Asia/Manila";

  function parse(value) {

    if (!value) return null;

    if (value instanceof Date) {
      return Number.isNaN(value.getTime())
        ? null
        : new Date(value.getTime());
    }

    let timestamp = String(value)
      .trim()
      .replace(" ", "T");

    // Preserve timestamps that already have a timezone.
    const hasTimezone =
      /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);

    // Legacy database timestamps are assumed to be UTC.
    if (!hasTimezone && timestamp.includes("T")) {
      timestamp += "Z";
    }

    const date = new Date(timestamp);

    return Number.isNaN(date.getTime())
      ? null
      : date;
  }

  function format(value, options = {}) {

    const date = parse(value);

    if (!date) return "—";

    return new Intl.DateTimeFormat("en-PH", {
      ...options,
      timeZone: TIMEZONE
    }).format(date);
  }

  function date(value) {

    return format(value, {
      year: "numeric",
      month: "short",
      day: "numeric"
    });
  }

  function time(value) {

    return format(value, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    });
  }

  function dateTime(value) {

    return format(value, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    });
  }

  function dateKey(value = new Date()) {

    const parsed = parse(value);

    if (!parsed) return null;

    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(parsed);

    const get = type =>
      parts.find(part => part.type === type)?.value;

    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  function isToday(value) {

    const key = dateKey(value);

    return key !== null &&
      key === dateKey(new Date());
  }

  function relative(value) {

    const parsed = parse(value);

    if (!parsed) return "—";

    const seconds = Math.max(
      0,
      Math.floor((Date.now() - parsed.getTime()) / 1000)
    );

    if (seconds < 60) return "Just now";

    const minutes = Math.floor(seconds / 60);

    if (minutes < 60) {
      return `${minutes} ${minutes === 1
        ? "minute"
        : "minutes"} ago`;
    }

    const hours = Math.floor(minutes / 60);

    if (hours < 24) {
      return `${hours} ${hours === 1
        ? "hour"
        : "hours"} ago`;
    }

    const days = Math.floor(hours / 24);

    if (days < 7) {
      return `${days} ${days === 1
        ? "day"
        : "days"} ago`;
    }

    return dateTime(value);
  }

  window.JCNTime = {
    parse,
    format,
    date,
    time,
    dateTime,
    dateKey,
    isToday,
    relative
  };

})();