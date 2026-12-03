import React, { useRef } from "react";
import { ArrowUpDownIcon, CalendarIcon } from "./Icons";

const DATE_PRESETS = [
  { id: "all", label: "All Dates" },
  { id: "today", label: "Today" },
  { id: "7days", label: "Last 7 Days" },
  { id: "month", label: "This Month" },
];

export default function DateControlsBar({
  dateFilter,
  selectedDate,
  sortOrder,
  onDateFilterChange,
  onSelectedDateChange,
  onToggleSortOrder,
  totalCount,
  shownCount,
}) {
  const dateInputRef = useRef(null);

  function openDatePicker() {
    const input = dateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === "function") {
      try {
        input.showPicker();
        return;
      } catch {
        // Fallback below if browser blocks showPicker
      }
    }
    input.focus();
    input.click();
  }

  return (
    <div className="date-toolbar">
      <div className="date-preset-group">
        {DATE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`filter-pill ${dateFilter === preset.id ? "active" : ""}`}
            onClick={() => {
              onDateFilterChange(preset.id);
              if (preset.id !== "custom") onSelectedDateChange("");
            }}
          >
            {preset.label}
          </button>
        ))}

        <div
          className={`date-picker-pill ${dateFilter === "custom" ? "active" : ""}`}
          onClick={openDatePicker}
        >
          <CalendarIcon size={13} />
          <span className="date-picker-prefix">By Date:</span>
          <input
            ref={dateInputRef}
            type="date"
            className="native-date-input"
            value={selectedDate}
            onChange={(e) => {
              const val = e.target.value;
              onSelectedDateChange(val);
              onDateFilterChange(val ? "custom" : "all");
            }}
            onClick={(e) => {
              e.stopPropagation();
              openDatePicker();
            }}
            aria-label="Filter emails by specific date"
          />
        </div>

        {dateFilter !== "all" && (
          <button
            type="button"
            className="filter-pill clear-date-pill"
            onClick={() => {
              onDateFilterChange("all");
              onSelectedDateChange("");
            }}
          >
            Reset Date
          </button>
        )}
      </div>

      <div className="date-toolbar-right">
        {typeof shownCount === "number" && typeof totalCount === "number" && (
          <span className="muted-sm date-count-label">
            Showing {shownCount} of {totalCount}
          </span>
        )}
        <button
          type="button"
          className="pill-action sort-toggle-btn"
          onClick={onToggleSortOrder}
          title="Toggle chronological sort order"
        >
          <ArrowUpDownIcon size={13} />
          <span>{sortOrder === "desc" ? "Newest First" : "Oldest First"}</span>
        </button>
      </div>
    </div>
  );
}
