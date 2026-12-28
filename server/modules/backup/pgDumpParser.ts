export interface ParsedCopyBlock {
  table: string;
  columns: string[];
  rows: Array<Array<string | null>>;
}

export interface ParsedInsertRow {
  table: string;
  columns: string[];
  values: Array<string | number | boolean | null>;
}

export interface ParsedSequenceValue {
  sequence: string;
  value: number;
  isCalled: boolean;
}

export interface ParsedPgDumpSql {
  copyBlocks: ParsedCopyBlock[];
  inserts: ParsedInsertRow[];
  sequences: ParsedSequenceValue[];
}

function unquoteIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed;
}

function stripSchemaPrefix(raw: string): { schema: string | null; name: string } {
  const trimmed = raw.trim();
  // Match optional schema."table" or schema.table
  let inQuotes = false;
  let dotIndex = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === '.' && !inQuotes) {
      dotIndex = i;
      break;
    }
  }
  if (dotIndex === -1) {
    return { schema: null, name: unquoteIdentifier(trimmed) };
  }
  return {
    schema: unquoteIdentifier(trimmed.slice(0, dotIndex)),
    name: unquoteIdentifier(trimmed.slice(dotIndex + 1)),
  };
}

function splitIdentifierList(raw: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      if (inQuotes && raw[i + 1] === '"') {
        current += '""';
        i += 1;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(unquoteIdentifier(current));
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    result.push(unquoteIdentifier(current));
  }
  return result;
}

export function unescapePgCopyField(field: string): string | null {
  if (field === '\\N') return null;
  if (!field.includes('\\')) return field;

  let out = '';
  for (let i = 0; i < field.length; i += 1) {
    const ch = field[i];
    if (ch !== '\\' || i + 1 >= field.length) {
      out += ch;
      continue;
    }
    const next = field[i + 1];
    switch (next) {
      case 'b':
        out += '\b';
        i += 1;
        break;
      case 'f':
        out += '\f';
        i += 1;
        break;
      case 'n':
        out += '\n';
        i += 1;
        break;
      case 'r':
        out += '\r';
        i += 1;
        break;
      case 't':
        out += '\t';
        i += 1;
        break;
      case 'v':
        out += '\v';
        i += 1;
        break;
      case '\\':
        out += '\\';
        i += 1;
        break;
      case 'x': {
        const hex = field.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 3;
        } else {
          out += next;
          i += 1;
        }
        break;
      }
      default: {
        const oct = field.slice(i + 1, i + 4);
        if (/^[0-7]{3}$/.test(oct)) {
          out += String.fromCharCode(Number.parseInt(oct, 8));
          i += 3;
        } else {
          out += next;
          i += 1;
        }
      }
    }
  }
  return out;
}

function parseSqlValuesList(raw: string): Array<string | number | boolean | null> {
  const values: Array<string | number | boolean | null> = [];
  let i = 0;

  const skipWhitespace = () => {
    while (i < raw.length && /\s/.test(raw[i])) i += 1;
  };

  while (i < raw.length) {
    skipWhitespace();
    if (i >= raw.length) break;

    // Single-quoted string literal (with optional E'...' escape prefix)
    if (
      (raw[i] === 'E' || raw[i] === 'e') &&
      raw[i + 1] === "'"
    ) {
      i += 2;
      let str = '';
      while (i < raw.length) {
        const ch = raw[i];
        if (ch === '\\' && i + 1 < raw.length) {
          const next = raw[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 'r') str += '\r';
          else if (next === 't') str += '\t';
          else if (next === '\\') str += '\\';
          else if (next === "'") str += "'";
          else str += next;
          i += 2;
        } else if (ch === "'" && raw[i + 1] === "'") {
          str += "'";
          i += 2;
        } else if (ch === "'") {
          i += 1;
          break;
        } else {
          str += ch;
          i += 1;
        }
      }
      // Consume optional type cast like ::jsonb or ::uuid
      skipWhitespace();
      if (raw.slice(i, i + 2) === '::') {
        while (i < raw.length && raw[i] !== ',') i += 1;
      }
      values.push(str);
    } else if (raw[i] === "'") {
      i += 1;
      let str = '';
      while (i < raw.length) {
        if (raw[i] === "'" && raw[i + 1] === "'") {
          str += "'";
          i += 2;
        } else if (raw[i] === "'") {
          i += 1;
          break;
        } else {
          str += raw[i];
          i += 1;
        }
      }
      skipWhitespace();
      if (raw.slice(i, i + 2) === '::') {
        while (i < raw.length && raw[i] !== ',') i += 1;
      }
      values.push(str);
    } else {
      let token = '';
      while (i < raw.length && raw[i] !== ',') {
        token += raw[i];
        i += 1;
      }
      const clean = token.trim().replace(/::[a-zA-Z0-9_.\s[\]"]+$/, '').trim();
      const upper = clean.toUpperCase();
      if (upper === 'NULL') {
        values.push(null);
      } else if (upper === 'TRUE' || upper === 'T') {
        values.push(true);
      } else if (upper === 'FALSE' || upper === 'F') {
        values.push(false);
      } else if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(clean)) {
        values.push(clean); // Keep numeric as string to preserve full decimal/bigint precision
      } else {
        values.push(clean);
      }
    }

    skipWhitespace();
    if (raw[i] === ',') {
      i += 1;
    }
  }
  return values;
}

/**
 * Parses data-loading statements from a `pg_dump --no-owner --no-acl` plain SQL file:
 * - `COPY [public.]table (col1, col2) FROM stdin; ... \.`
 * - `INSERT INTO [public.]table (col1, col2) VALUES (...);`
 * - `SELECT pg_catalog.setval('public.seq', 42, true);`
 *
 * DDL statements are intentionally ignored so restore only populates verified existing tables
 * using parameterized queries inside a transaction (zero raw SQL execution of untrusted files).
 */
export function parsePgDumpSql(sqlText: string): ParsedPgDumpSql {
  const lines = sqlText.replace(/\r\n/g, '\n').split('\n');
  const copyBlocks: ParsedCopyBlock[] = [];
  const inserts: ParsedInsertRow[] = [];
  const sequences: ParsedSequenceValue[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('--')) continue;

    // 1. COPY ... FROM stdin;
    const copyMatch = /^COPY\s+([^\s(]+)\s*\((.+)\)\s+FROM\s+stdin;$/i.exec(trimmed);
    if (copyMatch) {
      const target = stripSchemaPrefix(copyMatch[1]);
      if (target.schema && target.schema !== 'public') {
        // Skip non-public COPY blocks until terminator
        while (i + 1 < lines.length && lines[i + 1] !== '\\.') i += 1;
        i += 1;
        continue;
      }
      const columns = splitIdentifierList(copyMatch[2]);
      const rows: Array<Array<string | null>> = [];
      while (i + 1 < lines.length) {
        i += 1;
        const dataLine = lines[i];
        if (dataLine === '\\.') break;
        const rawFields = dataLine.split('\t');
        if (rawFields.length !== columns.length) {
          throw new Error(
            `COPY block for table "${target.name}" has ${rawFields.length} fields, expected ${columns.length}.`,
          );
        }
        rows.push(rawFields.map((field) => unescapePgCopyField(field)));
      }
      copyBlocks.push({
        table: target.name,
        columns,
        rows,
      });
      continue;
    }

    // 2. SELECT pg_catalog.setval(...)
    const setvalMatch =
      /^SELECT\s+(?:pg_catalog\.)?setval\(\s*'([^']+)'\s*,\s*(\d+)\s*(?:,\s*(true|false))?\s*\);$/i.exec(
        trimmed,
      );
    if (setvalMatch) {
      const seqRef = stripSchemaPrefix(setvalMatch[1]);
      const val = Number.parseInt(setvalMatch[2], 10);
      if (Number.isSafeInteger(val) && (!seqRef.schema || seqRef.schema === 'public')) {
        sequences.push({
          sequence: seqRef.name,
          value: val,
          isCalled: setvalMatch[3] ? setvalMatch[3].toLowerCase() === 'true' : true,
        });
      }
      continue;
    }

    // 3. Single-line or multi-line INSERT INTO ... VALUES (...);
    if (/^INSERT\s+INTO\s+/i.test(trimmed)) {
      let stmt = trimmed;
      while (!stmt.endsWith(';') && i + 1 < lines.length) {
        i += 1;
        stmt += `\n${lines[i]}`;
      }
      const insertMatch =
        /^INSERT\s+INTO\s+([^\s(]+)\s*\(([^)]+)\)\s+VALUES\s*\(([\s\S]+)\)\s*;$/i.exec(stmt);
      if (insertMatch) {
        const target = stripSchemaPrefix(insertMatch[1]);
        if (!target.schema || target.schema === 'public') {
          inserts.push({
            table: target.name,
            columns: splitIdentifierList(insertMatch[2]),
            values: parseSqlValuesList(insertMatch[3]),
          });
        }
      }
    }
  }

  return { copyBlocks, inserts, sequences };
}
