export function getMailTimestamp(mail) {
  return mail?.mail_date || mail?.created_at || "";
}

export function parseMailDate(timestampStr) {
  if (!timestampStr) return null;
  const normalized = String(timestampStr).trim().replace(" ", "T");
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getLocalDateKey(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getMailDateKey(timestampStr) {
  const str = String(timestampStr || "").trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = parseMailDate(str);
  return parsed ? getLocalDateKey(parsed) : "unknown";
}

export function formatDateHeading(dateKey) {
  if (!dateKey || dateKey === "unknown") return "Unknown Date";
  const todayKey = getLocalDateKey(new Date());
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getLocalDateKey(yesterday);

  const parsed = parseMailDate(`${dateKey} 00:00:00`);
  const formatted = parsed
    ? parsed.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : dateKey;

  if (dateKey === todayKey) return `Today · ${formatted}`;
  if (dateKey === yesterdayKey) return `Yesterday · ${formatted}`;
  return formatted;
}

export function formatAlignedDateTime(timestampStr) {
  const parsed = parseMailDate(timestampStr);
  if (!parsed) {
    return {
      dateLabel: getMailDateKey(timestampStr),
      timeLabel: "--:--",
    };
  }
  const dateLabel = parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
  const timeLabel = parsed.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return { dateLabel, timeLabel };
}

export function matchesDateFilter(mail, dateFilter, selectedDate) {
  if (!dateFilter || dateFilter === "all") return true;
  const ts = getMailTimestamp(mail);
  const mailKey = getMailDateKey(ts);
  if (mailKey === "unknown") return false;

  if (dateFilter === "custom") {
    return !selectedDate || mailKey === selectedDate;
  }

  const now = new Date();
  const todayKey = getLocalDateKey(now);

  if (dateFilter === "today") {
    return mailKey === todayKey;
  }

  if (dateFilter === "7days") {
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - 6);
    const cutoffKey = getLocalDateKey(cutoff);
    return mailKey >= cutoffKey && mailKey <= todayKey;
  }

  if (dateFilter === "month") {
    const monthPrefix = todayKey.slice(0, 7);
    return mailKey.startsWith(monthPrefix);
  }

  return true;
}

export function sortAndGroupEmailsByDate(emails, { dateFilter = "all", selectedDate = "", sortOrder = "desc" } = {}) {
  const filtered = (emails || []).filter((mail) =>
    matchesDateFilter(mail, dateFilter, selectedDate)
  );

  const sorted = [...filtered].sort((a, b) => {
    const tsA = getMailTimestamp(a);
    const tsB = getMailTimestamp(b);
    const cmp = tsA.localeCompare(tsB);
    if (cmp !== 0) return sortOrder === "asc" ? cmp : -cmp;
    return sortOrder === "asc" ? (a.id || 0) - (b.id || 0) : (b.id || 0) - (a.id || 0);
  });

  const groups = [];
  const groupMap = new Map();

  for (const mail of sorted) {
    const dateKey = getMailDateKey(getMailTimestamp(mail));
    if (!groupMap.has(dateKey)) {
      const group = {
        dateKey,
        heading: formatDateHeading(dateKey),
        emails: [],
      };
      groupMap.set(dateKey, group);
      groups.push(group);
    }
    groupMap.get(dateKey).emails.push(mail);
  }

  return { sorted, groups };
}
