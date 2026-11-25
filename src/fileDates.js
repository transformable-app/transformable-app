const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = 24 * 60 * 60 * 1000;
const pad = value => String(value).padStart(2, '0');

export function formatFileModified(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const listing = /^(\w{3})\s+(\d{1,2})\s+(\d{2}:\d{2}|\d{4})$/.exec(value.trim());
  if (listing && months.includes(listing[1])) {
    return `${listing[1]} ${pad(listing[2])}, ${listing[3]}`;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  // Match OpenSSH's date precision: recent entries show local time; older
  // entries (and timestamps over a day in the future) show the year.
  const recent = date.getTime() >= now - 182 * day && date.getTime() <= now + day;
  const detail = recent ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : date.getFullYear();
  return `${months[date.getMonth()]} ${pad(date.getDate())}, ${detail}`;
}
