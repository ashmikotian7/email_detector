import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import DateControlsBar from "./DateControlsBar";
import { ShieldAlertIcon, ShieldCheckIcon, TrashIcon } from "./Icons";
import { formatAlignedDateTime, getMailTimestamp, sortAndGroupEmailsByDate } from "../utils/dateUtils";

export default function InboxList({ refreshKey, imapConnected = false, onInboxChange }) {
  const [emails, setEmails] = useState([]);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [dateFilter, setDateFilter] = useState("all");
  const [selectedDate, setSelectedDate] = useState("");
  const [sortOrder, setSortOrder] = useState("desc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadEmails(selectedFilter = filter) {
    setLoading(true);
    setError("");
    try {
      const data = await api.listEmails(selectedFilter);
      const list = (data.emails || []).filter((item) => imapConnected || item.source !== "imap");
      setEmails(list);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadEmails(filter);
  }, [filter, refreshKey, imapConnected]);

  async function handleDelete(id) {
    try {
      await api.deleteEmail(id);
      setEmails((prev) => prev.filter((item) => item.id !== id));
      if (onInboxChange) onInboxChange();
    } catch (err) {
      setError(err.message);
    }
  }

  const searchFiltered = useMemo(() => {
    if (!search.trim()) return emails;
    const q = search.toLowerCase();
    return emails.filter(
      (mail) =>
        mail.sender.toLowerCase().includes(q) ||
        mail.subject.toLowerCase().includes(q) ||
        mail.body.toLowerCase().includes(q)
    );
  }, [emails, search]);

  const { sorted: filteredEmails, groups: groupedEmails } = useMemo(
    () =>
      sortAndGroupEmailsByDate(searchFiltered, {
        dateFilter,
        selectedDate,
        sortOrder,
      }),
    [searchFiltered, dateFilter, selectedDate, sortOrder]
  );

  return (
    <div className="open-section">
      <div className="section-toolbar">
        <div>
          <span className="pane-kicker">SQLITE PERSISTENCE</span>
          <h2>Incoming Mail Stream</h2>
        </div>

        <div className="inbox-controls">
          <input
            type="text"
            className="search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sender, subject..."
          />
          <div className="filter-group">
            {["all", "spam", "ham"].map((type) => (
              <button
                key={type}
                type="button"
                className={`filter-pill ${filter === type ? `active ${type}` : ""}`}
                onClick={() => setFilter(type)}
              >
                {type.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      </div>

      <DateControlsBar
        dateFilter={dateFilter}
        selectedDate={selectedDate}
        sortOrder={sortOrder}
        onDateFilterChange={setDateFilter}
        onSelectedDateChange={setSelectedDate}
        onToggleSortOrder={() => setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
        totalCount={searchFiltered.length}
        shownCount={filteredEmails.length}
      />

      {error && <div className="alert error">{error}</div>}

      {loading ? (
        <div className="empty-state">Loading scanned emails...</div>
      ) : filteredEmails.length === 0 ? (
        <div className="empty-state">
          {filter === "all" && !search.trim() && dateFilter === "all"
            ? "No scanned emails in your inbox yet. Use the Incoming Mail Scanner to check an email."
            : `No ${filter === "all" ? "" : `${filter.toUpperCase()} `}emails found${
                search.trim() ? ` matching "${search.trim()}"` : ""
              }${dateFilter !== "all" ? " for the selected date" : ""}.`}
        </div>
      ) : (
        <div className="date-grouped-stream">
          {groupedEmails.map((group) => (
            <div key={group.dateKey} className="date-group-block">
              <div className="date-group-header">
                <span className="date-group-title">{group.heading}</span>
                <span className="date-group-count">
                  {group.emails.length} {group.emails.length === 1 ? "mail" : "mails"}
                </span>
              </div>

              <div className="stream-list">
                {group.emails.map((mail) => {
                  const { dateLabel, timeLabel } = formatAlignedDateTime(getMailTimestamp(mail));
                  return (
                    <article key={mail.id} className={`stream-row ${mail.is_spam ? "spam" : "ham"}`}>
                      <div className="stream-left-bar" />
                      <div className="mail-datetime-col" title={getMailTimestamp(mail)}>
                        <span className="mail-time-val">{timeLabel}</span>
                        <span className="mail-date-val">{dateLabel}</span>
                      </div>
                      <div className="stream-content">
                        <div className="stream-top">
                          <div className="stream-title-group">
                            <span className={`badge ${mail.is_spam ? "spam" : "ham"}`}>
                              {mail.is_spam ? (
                                <>
                                  <ShieldAlertIcon size={12} /> SPAM
                                </>
                              ) : (
                                <>
                                  <ShieldCheckIcon size={12} /> HAM
                                </>
                              )}
                            </span>
                            <strong className="stream-subject">{mail.subject}</strong>
                            {mail.source === "imap" && <span className="source-tag">IMAP</span>}
                            <span className="muted-sm">from {mail.sender}</span>
                          </div>

                          <div className="stream-actions">
                            <span className="conf-pill">{mail.confidence}% conf</span>
                            <button
                              type="button"
                              className="icon-btn-danger"
                              onClick={() => handleDelete(mail.id)}
                              title="Delete mail"
                            >
                              <TrashIcon size={15} />
                            </button>
                          </div>
                        </div>

                        <p className={`mail-verdict-banner ${mail.is_spam ? "spam" : "ham"}`}>
                          {mail.is_spam
                            ? "🚨 Verdict: This mail is SPAM"
                            : "✅ Verdict: This mail is HAM (Legitimate)"}
                        </p>
                        <p className="mail-body-text">{mail.body}</p>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
