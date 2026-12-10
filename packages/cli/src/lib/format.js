/** Output helpers, explicit jsonMode param (no module-level mutable global — testable). */

// C0 controls (0x00-0x1F, 0x7F) and C1 controls (0x80-0x9F) — includes the
// ESC (0x1B) / BEL (0x07) bytes that start ANSI/OSC terminal escape
// sequences. Server-returned strings (pack/item titles, search snippets,
// ids, ...) are untrusted and get spliced directly into plain console.log
// lines in human-readable (non-JSON) output; strip control characters
// there so a malicious title/snippet can't move the cursor, clear the
// screen, or otherwise manipulate the terminal. JSON mode is unaffected —
// JSON.stringify already \u-escapes control characters.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

// ASOS-920: a line break or tab becomes one space, so words on two lines don't run together ("low energy.You asked for").
const BREAKS = / *[\t\n\v\f\r]+ */g;

export function sanitizeText(value) {
  return String(value ?? "").replace(BREAKS, " ").replace(CONTROL_CHARS, "");
}

export function printOut(data, jsonMode) {
  if (jsonMode) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(typeof data === "string" ? sanitizeText(data) : data);
  }
}

export function printTable(rows, jsonMode) {
  if (jsonMode) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) {
    console.log("(none)");
    return;
  }
  const keys = Object.keys(rows[0]);
  // Sanitize cell values (server-controlled) before measuring widths/padding
  // so control characters can't both corrupt the terminal *and* desync the
  // column alignment (a stripped char would otherwise still have counted
  // toward `.length`/`.padEnd`).
  const cells = rows.map((r) => keys.map((k) => sanitizeText(r[k])));
  const widths = keys.map((k, i) => Math.max(k.length, ...cells.map((row) => row[i].length)));
  const header = keys.map((k, i) => k.padEnd(widths[i])).join("  ");
  const divider = widths.map((w) => "-".repeat(w)).join("  ");
  console.log(header);
  console.log(divider);
  for (const row of cells) {
    console.log(row.map((cell, i) => cell.padEnd(widths[i])).join("  "));
  }
}
