import { redactResultSlipText } from './redaction.js';

export interface ChildAlias {
  label: string; // e.g. "Child 1"
  number: number; // 1-based index
  studentId: string;
  displayName: string; // full name (server/UI only)
  firstName: string; // first name (used when replying to parent)
  nameParts: string[]; // unique-candidate name tokens (>= 2 chars, lowercased)
  rawNameParts: string[]; // original-cased tokens (>= 2 chars)
  username: string | null; // never sent to AI
}

export interface AmbiguousChildMention {
  token: string;
  matches: ChildAlias[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeUnicodeWordRegex(token: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * Builds deterministic anonymous labels ("Child 1", "Child 2", ...) for a parent's linked children.
 */
export function buildChildAliases(
  students: Array<{ id: string; displayName: string; username?: string | null }>,
): ChildAlias[] {
  return students.map((student, idx) => {
    const trimmedFull = student.displayName.trim().replace(/\s+/g, ' ');
    const parts = trimmedFull
      .split(/[\s\-_]+/)
      .map((p) => p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter((p) => p.length >= 2);
    const firstName =
      trimmedFull.split(/\s+/)[0]?.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') ||
      trimmedFull ||
      `Child ${idx + 1}`;
    const num = idx + 1;
    return {
      label: `Child ${num}`,
      number: num,
      studentId: student.id,
      displayName: trimmedFull,
      firstName,
      nameParts: Array.from(new Set(parts.map((p) => p.toLowerCase()))),
      rawNameParts: Array.from(new Set(parts)),
      username: student.username?.trim() || null,
    };
  });
}

/**
 * Detects if the parent typed a first name, last name, or partial name that matches
 * MORE than one linked child (unless disambiguated by a full name).
 */
export function findAmbiguousChildMentions(
  text: string,
  aliases: ChildAlias[],
): AmbiguousChildMention[] {
  if (!text || aliases.length < 2) return [];

  // Step 1: mask out exact full names first so "Jean Mbarga" doesn't flag "Jean" or "Mbarga".
  let working = text;
  const fullNames = aliases
    .filter((a) => a.displayName.length >= 2)
    .slice()
    .sort((a, b) => b.displayName.length - a.displayName.length);

  for (const alias of fullNames) {
    working = working.replace(makeUnicodeWordRegex(alias.displayName), ' ');
  }

  // Step 2: map shared single-word tokens -> matching children
  const tokenToAliases = new Map<string, ChildAlias[]>();
  for (const alias of aliases) {
    for (const part of alias.nameParts) {
      const list = tokenToAliases.get(part) ?? [];
      if (!list.some((item) => item.studentId === alias.studentId)) {
        list.push(alias);
      }
      tokenToAliases.set(part, list);
    }
  }

  const ambiguities: AmbiguousChildMention[] = [];
  for (const [token, matches] of tokenToAliases.entries()) {
    if (matches.length < 2) continue;
    const re = makeUnicodeWordRegex(token);
    if (re.test(working)) {
      ambiguities.push({ token, matches });
    }
  }

  return ambiguities;
}

export function buildClarificationPrompt(ambiguities: AmbiguousChildMention[]): string {
  const uniqueNames = new Map<string, string>();
  for (const amb of ambiguities) {
    for (const child of amb.matches) {
      uniqueNames.set(child.studentId, child.displayName);
    }
  }
  const names = Array.from(uniqueNames.values());
  const formatted =
    names.length === 2
      ? `${names[0]} or ${names[1]}`
      : names.length > 2
        ? `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`
        : names[0] ?? 'one of your children';
  return `To make sure I answer about the right child, did you mean ${formatted}? Please mention their full name and I'll check right away.`;
}

/**
 * Replaces every linked child's real name (full, first, last, any capitalization)
 * with "Child 1", "Child 2", etc., and strips usernames, matricules, emails, and phones.
 * Also scrubs any lingering ambiguous shared name token so NO real name ever leaves the server.
 */
export function anonymizeParentText(text: string, aliases: ChildAlias[]): string {
  if (!text) return text;
  let out = text;

  // 1. Replace full names longest-first
  const fullMatches = aliases
    .filter((a) => a.displayName.length >= 2)
    .slice()
    .sort((a, b) => b.displayName.length - a.displayName.length);
  for (const alias of fullMatches) {
    out = out.replace(makeUnicodeWordRegex(alias.displayName), alias.label);
  }

  // 2. Count which single-word tokens uniquely identify one child vs are shared
  const tokenOwners = new Map<string, ChildAlias[]>();
  for (const alias of aliases) {
    for (const part of alias.nameParts) {
      const list = tokenOwners.get(part) ?? [];
      if (!list.some((item) => item.studentId === alias.studentId)) {
        list.push(alias);
      }
      tokenOwners.set(part, list);
    }
  }

  const sortedTokens = Array.from(tokenOwners.keys()).sort((a, b) => b.length - a.length);
  for (const token of sortedTokens) {
    const owners = tokenOwners.get(token)!;
    const replacement = owners.length === 1 ? owners[0].label : '[child]';
    out = out.replace(makeUnicodeWordRegex(token), replacement);
  }

  // 3. Scrub usernames explicitly (never sent to provider)
  const usernames = aliases
    .map((a) => a.username)
    .filter((u): u is string => Boolean(u && u.length >= 2))
    .sort((a, b) => b.length - a.length);
  for (const username of usernames) {
    out = out.replace(makeUnicodeWordRegex(username), '[REDACTED_USER]');
  }

  // 4. Scrub matricules, emails, phone numbers, and labelled names (without overwriting "Child N")
  const redacted = redactResultSlipText(out);
  return redacted.redactedText;
}

/**
 * Replaces anonymous labels ("Child 1", "Child 2") in the AI reply back to first names
 * (or full display name only when two linked children share the exact same first name).
 */
export function deanonymizeParentReply(text: string, aliases: ChildAlias[]): string {
  if (!text || aliases.length === 0) return text;

  const firstNameCounts = new Map<string, number>();
  for (const alias of aliases) {
    const key = alias.firstName.toLowerCase();
    firstNameCounts.set(key, (firstNameCounts.get(key) ?? 0) + 1);
  }

  let out = text;
  // Replace higher numbers first so "Child 10" is never mangled by "Child 1"
  const sorted = aliases.slice().sort((a, b) => b.number - a.number);
  for (const alias of sorted) {
    const isDuplicateFirst = (firstNameCounts.get(alias.firstName.toLowerCase()) ?? 0) > 1;
    const friendlyName = isDuplicateFirst ? alias.displayName : alias.firstName;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])Child\\s+${alias.number}(?!\\d)`, 'giu');
    out = out.replace(re, friendlyName);
  }
  return out;
}
