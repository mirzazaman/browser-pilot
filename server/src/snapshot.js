// Helpers that keep page snapshots small enough to be useful to an agent.

const indentOf = (line) => line.length - line.trimStart().length;

/** Adds every parent line of the wanted lines, so each match keeps its place in the page. */
function withParents(lines, wanted) {
  const keep = new Set(wanted);
  for (const i of wanted) {
    let depth = indentOf(lines[i]);
    for (let j = i - 1; j >= 0 && depth > 0; j--) {
      const d = indentOf(lines[j]);
      if (d < depth) { depth = d; if (keep.has(j)) break; keep.add(j); }
    }
  }
  return [...keep].sort((a, b) => a - b).map((i) => lines[i]);
}

function matcher(query) {
  const regex = /^\/(.+)\/([a-z]*)$/s.exec(query);
  if (regex) { const r = new RegExp(regex[1], regex[2].replace(/[gy]/g, "") || "i"); return (line) => r.test(line); }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (line) => { const l = line.toLowerCase(); return words.every((w) => l.includes(w)); };
}

/** Lines that contain all words of the query (or match /regex/), with their parents. */
export function searchSnapshot(snapshot, query) {
  const lines = snapshot.split("\n");
  const matches = matcher(query);
  const hits = lines.flatMap((line, i) => (matches(line) ? [i] : []));
  return { count: hits.length, text: withParents(lines, hits).join("\n") };
}

/** What is new or changed since `before`, or null when a full snapshot reads better. */
export function diffSnapshot(before, after) {
  if (before === after) return { added: 0, removed: 0, text: "" };
  const counts = new Map();
  for (const line of before.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  const lines = after.split("\n");
  const fresh = lines.flatMap((line, i) => {
    const n = counts.get(line) ?? 0;
    if (n) { counts.set(line, n - 1); return []; }
    return [i];
  });
  const removed = [...counts.values()].reduce((a, b) => a + b, 0);
  if (fresh.length > lines.length * 0.5) return null;
  return { added: fresh.length, removed, text: withParents(lines, fresh).join("\n") };
}

export function truncate(text, max, hint) {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf("\n", max);
  return `${text.slice(0, cut > max / 2 ? cut : max)}\n… ${text.length - max} more characters. ${hint}`;
}
