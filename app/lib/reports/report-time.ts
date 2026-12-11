const DEFAULT_REPORT_TIME_ZONE = "Asia/Ho_Chi_Minh";

export function resolveReportTimeZone(value: unknown): string {
  if (typeof value === "string" && value.length <= 100 && /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) {
    try {
      return new Intl.DateTimeFormat("vi-VN", { timeZone: value }).resolvedOptions().timeZone;
    } catch {
      // Older clients or unsupported zone identifiers use the report default.
    }
  }
  return DEFAULT_REPORT_TIME_ZONE;
}

export function getLocalReportTimeZone(): string {
  return typeof window === "undefined"
    ? DEFAULT_REPORT_TIME_ZONE
    : resolveReportTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export function meetingReportTime(createdAt: unknown, duration: unknown, dateContext: unknown, timeZone: string) {
  const unknownTime = "không rõ";
  const context = typeof dateContext === "string" ? dateContext.trim() : "";
  const start = typeof createdAt === "number" && Number.isFinite(new Date(createdAt).getTime())
    ? new Date(createdAt)
    // A legacy timestamp without an offset cannot be parsed independently of the server zone.
    : new Date(/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(context) ? Date.parse(context) : NaN);
  if (!Number.isFinite(start.getTime())) {
    return { start: context || unknownTime, end: unknownTime, range: unknownTime };
  }

  const dateFormat = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
  });
  const timeFormat = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const startDay = dateFormat.format(start);
  const startTime = timeFormat.format(start);
  const end = new Date(typeof duration === "number" && duration > 0 ? start.getTime() + duration * 1000 : NaN);
  const startLabel = `${startTime}, ngày ${startDay}`;

  if (!Number.isFinite(end.getTime())) {
    return { start: startLabel, end: unknownTime, range: startLabel };
  }

  const endDay = dateFormat.format(end);
  const endTime = timeFormat.format(end);
  const endLabel = `${endTime}, ngày ${endDay}`;
  return {
    start: startLabel,
    end: endLabel,
    range: startDay === endDay ? `${startTime} - ${endLabel}` : `${startLabel} - ${endLabel}`,
  };
}
