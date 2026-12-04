// Optional per-window ICON (an emoji) — a memory "chunk" that rides ON TOP of the 五行 colour,
// so a window can read as e.g. a green 🐛 (wood + "the bugfix one"). Icons carry NO symbolism;
// they're purely a visual handle so people can tell projects/windows apart at a glance without
// needing the 五行 reading. The element colour still applies (card wash + neon ring); the icon
// just replaces the glyph shown on the chip. No icon ⇒ the chip shows the element glyph as before.
//
// Curated for breadth and legibility at a tiny size — common dev/work concepts, two rows of ten.
export const AGENT_ICONS = [
  "🚀",
  "🐛",
  "🎨",
  "🧪",
  "📦",
  "🔧",
  "🗂️",
  "💡",
  "🔥",
  "⭐",
  "🌱",
  "🧩",
  "📝",
  "🔍",
  "🛠️",
  "🧠",
  "⚙️",
  "🌐",
  "🔒",
  "📊",
] as const;

export type AgentIcon = (typeof AGENT_ICONS)[number];

/// True if `s` is one of the curated icons. Used by persistence to validate a restored value
/// (so a stale/removed icon from an older build is dropped rather than shown broken).
export function isAgentIcon(s: unknown): s is AgentIcon {
  return typeof s === "string" && (AGENT_ICONS as readonly string[]).includes(s);
}
