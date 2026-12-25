export interface RedactionOptions {
  knownNames?: string[];
  knownUsernames?: string[];
}

export interface RedactionResult {
  redactedText: string;
  redactionCount: number;
  appliedLabels: string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Removes student names, matricule/registration IDs, emails, and phone numbers
 * from extracted result-slip text before sending to an external AI provider.
 */
export function redactResultSlipText(
  rawText: string,
  options: RedactionOptions = {},
): RedactionResult {
  let text = rawText;
  let redactionCount = 0;
  const applied = new Set<string>();

  const applyGroupReplace = (
    pattern: RegExp,
    replacer: (...args: string[]) => string,
    label: string,
  ) => {
    text = text.replace(pattern, (...args) => {
      redactionCount += 1;
      applied.add(label);
      return replacer(...(args as string[]));
    });
  };

  applyGroupReplace(
    /\b(student\s+name|full\s+name|candidate\s+name|name|nom(?:\s+et\s+pr[eé]nom[s]?)?|pr[eé]nom[s]?)\s*([:\-])\s*[^\n]{2,100}/gi,
    (_full, prefix, sep) => `${prefix}${sep} [REDACTED_NAME]`,
    'labelled_name',
  );

  applyGroupReplace(
    /\b(matricule(?:\s*(?:no|num|number|#))?|reg(?:istration)?\s*(?:no|num|number|#|\.)|student\s*(?:id|no|number|#)|id\s*(?:no|number|#)|matric\.?\s*(?:no|#)?|cne|massar)\s*([:\-]?)\s*[A-Z0-9][A-Z0-9\/\-]{4,24}/gi,
    (_full, prefix, sep) => `${prefix}${sep || ':'} [REDACTED_ID]`,
    'labelled_matricule',
  );

  // Common Cameroonian/university matricule token formats (e.g., FE21A045, SC22P123, UB23A123, 21A1234)
  applyGroupReplace(
    /\b(?:UB|FE|SC|EN|HT|FA|FL|ED|HS|CT|FS|SM)\d{2}[A-Z]{1,2}\d{2,5}\b/g,
    () => '[REDACTED_ID]',
    'matricule_pattern',
  );

  // Emails & phone numbers
  applyGroupReplace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    () => '[REDACTED_EMAIL]',
    'email',
  );
  applyGroupReplace(
    /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{3,4}\b/g,
    () => '[REDACTED_PHONE]',
    'phone',
  );

  // Known student display name tokens (whole words, >= 3 chars to avoid mangling course grades like "A", "B")
  const tokens = new Set<string>();
  for (const name of options.knownNames ?? []) {
    const trimmed = name.trim();
    if (trimmed.length >= 3) {
      tokens.add(trimmed);
      for (const part of trimmed.split(/\s+/)) {
        if (part.length >= 3) tokens.add(part);
      }
    }
  }
  for (const username of options.knownUsernames ?? []) {
    const trimmed = username.trim();
    if (trimmed.length >= 3) tokens.add(trimmed);
  }

  // Sort longest first so full names match before individual parts
  const sortedTokens = Array.from(tokens).sort((a, b) => b.length - a.length);
  for (const token of sortedTokens) {
    const re = new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi');
    applyGroupReplace(re, () => '[REDACTED_NAME]', 'known_name');
  }

  return {
    redactedText: text,
    redactionCount,
    appliedLabels: Array.from(applied),
  };
}

/**
 * Wraps untrusted PDF/document text inside explicit data tags and neutralizes
 * any closing delimiter sequences so embedded text cannot override system instructions.
 */
export function wrapUntrustedDocumentText(label: string, rawText: string, maxChars = 18_000): string {
  const safeLabel = label.replace(/["<>]/g, '').slice(0, 80) || 'document';
  const truncated = rawText.length > maxChars ? `${rawText.slice(0, maxChars)}\n[...truncated...]` : rawText;
  const neutralized = truncated
    .replace(/<\/?\s*untrusted_document_data\b[^>]*>/gi, '[TAG_REMOVED]')
    .replace(/<\/?\s*system\b[^>]*>/gi, '[TAG_REMOVED]')
    .replace(/<\/?\s*instructions?\b[^>]*>/gi, '[TAG_REMOVED]');
  return `<untrusted_document_data source="${safeLabel}">\n${neutralized}\n</untrusted_document_data>`;
}

export interface AnonymousChildSnapshot {
  label: string; // e.g., "Child 1" (real name stays on client only)
  latestGpa: string | null;
  gpaScaleLabel: string | null;
  gpaTrend: string | null;
  hoursThisWeek: number;
  weeklyTargetHours: number | null;
  streakDays: number;
  weakCourses: string[];
  upcomingDeadlines: Array<{ courseCode: string; title: string; kind: string; dueDate: string }>;
  studyingNowCourse: string | null;
  planFollowedSummary: string | null;
  // Explicitly NO displayName, NO username, NO matricule, NO energy/heavy-day check-ins!
}

export function buildAnonymizedParentContext(children: AnonymousChildSnapshot[]): string {
  if (children.length === 0) {
    return 'No linked children are available.';
  }
  return JSON.stringify(
    {
      note: 'Use the anonymous labels (Child 1, Child 2, etc.) exactly as given.',
      children: children.map((c) => ({
        child: c.label,
        latestGpa: c.latestGpa,
        gpaScale: c.gpaScaleLabel,
        gpaTrend: c.gpaTrend,
        hoursThisWeek: c.hoursThisWeek,
        weeklyTargetHours: c.weeklyTargetHours,
        streakDays: c.streakDays,
        weakCourses: c.weakCourses,
        upcomingDeadlines: c.upcomingDeadlines,
        studyingNowCourse: c.studyingNowCourse,
        planFollowedSummary: c.planFollowedSummary,
      })),
    },
    null,
    2,
  );
}
