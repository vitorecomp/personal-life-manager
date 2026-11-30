/**
 * Quick-capture grammar and due-date helpers shared by the todos API bindings and the shell's
 * Quick Capture modal: `parseQuickCaptureFallback` mirrors the backend `/api/tasks/parse` NLP.
 */
export interface QuickCaptureParsed {
  clean_title: string;
  title?: string;
  tags: string[];
  energy_level?: string | null;
  priority?: string | null;
  scheduled_date?: string | null;
  due_at?: string | null;
  estimated_minutes?: number | null;
  estimate_minutes?: number | null;
  status?: string;
  project_hint?: string | null;
}

export function normalizeTaskEnergyLevel(
  raw: string | null | undefined,
): 'deep' | 'shallow' | 'quick' | null {
  if (!raw) return null;
  const e = String(raw).trim().toLowerCase().replace(/^@/, '');
  if (!e) return null;
  if (e.startsWith('deep')) return 'deep';
  if (e === 'shallow' || e.startsWith('low') || e === 'light') return 'shallow';
  if (e.startsWith('quick') || e === 'fast' || e === 'admin') return 'quick';
  return null;
}

export function isValidIsoCalendarDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export function toRfc3339DueDate(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (!isValidIsoCalendarDate(trimmed)) return undefined;
    return `${trimmed}T23:59:59Z`;
  }
  const datePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})T/);
  if (datePrefix && !isValidIsoCalendarDate(datePrefix[1]!)) {
    return undefined;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return trimmed;
}

function addDaysIsoDate(daysFromNow: number): string {
  const d = new Date(Date.now() + daysFromNow * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** Deterministic client-side fallback parser mirroring backend quick-capture NLP grammar */
export function parseQuickCaptureFallback(rawInput: string): QuickCaptureParsed {
  const tags: string[] = [];
  let energy_level: 'deep' | 'shallow' | 'quick' | null = null;
  let priority: 'urgent' | 'high' | 'medium' | 'low' | null = null;
  let scheduled_date: string | undefined = undefined;
  let estimated_minutes: number | undefined = undefined;
  let project_hint: string | null = null;

  let workingInput = rawInput.trim();

  // Extract multi-word relative date phrases before tokenizing
  workingInput = workingInput.replace(
    /\bin\s+(\d+)\s+days?\b[,;.]*/gi,
    (match, daysStr: string) => {
      const days = Number.parseInt(daysStr, 10);
      if (Number.isSafeInteger(days) && days >= 0 && days <= 36500) {
        scheduled_date = addDaysIsoDate(days);
        return ' ';
      }
      return match;
    },
  );

  workingInput = workingInput.replace(/\bnext\s+week\b[,;.]*/gi, () => {
    scheduled_date = addDaysIsoDate(7);
    return ' ';
  });

  const tokens = workingInput.trim().split(/\s+/).filter(Boolean);
  const titleWords: string[] = [];

  for (const rawTok of tokens) {
    const stripped = rawTok.replace(/[,;.]+$/, '');
    if (!stripped) {
      titleWords.push(rawTok);
      continue;
    }
    const lower = stripped.toLowerCase();

    if (stripped.startsWith('#') && stripped.length > 1) {
      const tag = lower.slice(1).replace(/[^a-z0-9_-]/g, '');
      if (tag) {
        if (!tags.includes(tag)) {
          tags.push(tag);
        }
        if (!project_hint) project_hint = tag;
      } else {
        titleWords.push(rawTok);
      }
    } else if (stripped.startsWith('+') && stripped.length > 1) {
      const proj = lower.slice(1).replace(/[^a-z0-9_-]/g, '');
      if (proj) {
        project_hint = proj;
      } else {
        titleWords.push(rawTok);
      }
    } else if (stripped.startsWith('@') && stripped.length > 1) {
      const e = lower.slice(1);
      if (e.startsWith('deep')) {
        energy_level = 'deep';
      } else if (e === 'shallow' || e.startsWith('low')) {
        energy_level = 'shallow';
      } else if (e.startsWith('quick') || e === 'fast') {
        energy_level = 'quick';
      } else {
        // Unrecognized @mention (e.g. @alice) belongs in clean_title
        titleWords.push(rawTok);
      }
    } else if (stripped.startsWith('!') && stripped.length > 1) {
      const p = lower.slice(1);
      if (p === 'p0' || p === 'p1' || p === 'urgent' || p === 'critical') {
        priority = 'urgent';
      } else if (p === 'p2' || p === 'high' || p === 'important') {
        priority = 'high';
      } else if (p === 'p3' || p.startsWith('med') || p === 'normal') {
        priority = 'medium';
      } else if (p === 'p4' || p === 'low') {
        priority = 'low';
      } else {
        titleWords.push(rawTok);
      }
    } else if (lower === 'today' || lower === 'tod' || lower === 'due:today') {
      scheduled_date = addDaysIsoDate(0);
    } else if (
      lower === 'tomorrow' ||
      lower === 'tmrw' ||
      lower === 'tom' ||
      lower === 'due:tomorrow'
    ) {
      scheduled_date = addDaysIsoDate(1);
    } else if (/^(?:due:)?(\d{4}-\d{2}-\d{2})$/i.test(stripped)) {
      const iso = lower.replace(/^due:/, '');
      const d = new Date(`${iso}T00:00:00Z`);
      const isValidCalendarDate = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
      if (isValidCalendarDate) {
        scheduled_date = iso;
      } else {
        titleWords.push(rawTok);
      }
    } else if (/^~?(\d+)h(\d+)(?:m|min|mins)?$/i.test(stripped)) {
      const m = stripped.match(/^~?(\d+)h(\d+)(?:m|min|mins)?$/i);
      const h = m ? Number.parseInt(m[1]!, 10) : Number.NaN;
      const minsPart = m ? Number.parseInt(m[2]!, 10) : Number.NaN;
      const mins = h * 60 + minsPart;
      if (
        Number.isSafeInteger(h) &&
        Number.isSafeInteger(minsPart) &&
        h >= 0 &&
        minsPart >= 0 &&
        Number.isSafeInteger(mins) &&
        mins >= 1 &&
        mins <= 1440
      ) {
        estimated_minutes = mins;
      } else {
        titleWords.push(rawTok);
      }
    } else if (/^~?(\d+)(?:m|min|mins)$/i.test(stripped)) {
      const m = stripped.match(/^~?(\d+)(?:m|min|mins)$/i);
      const mins = m ? Number.parseInt(m[1]!, 10) : Number.NaN;
      if (Number.isSafeInteger(mins) && mins >= 1 && mins <= 1440) {
        estimated_minutes = mins;
      } else {
        titleWords.push(rawTok);
      }
    } else if (/^~?(\d+(?:\.\d+)?)(?:h|hr|hrs)$/i.test(stripped)) {
      const m = stripped.match(/^~?(\d+(?:\.\d+)?)(?:h|hr|hrs)$/i);
      const hours = m ? Number.parseFloat(m[1]!) : Number.NaN;
      const mins = Math.round(hours * 60);
      if (
        Number.isFinite(hours) &&
        hours > 0 &&
        hours <= 24 &&
        Number.isSafeInteger(mins) &&
        mins >= 1 &&
        mins <= 1440
      ) {
        estimated_minutes = mins;
      } else {
        titleWords.push(rawTok);
      }
    } else {
      titleWords.push(rawTok);
    }
  }

  const clean_title = titleWords.join(' ').trim() || rawInput.trim();
  const due_at = scheduled_date ? `${scheduled_date}T23:59:59Z` : undefined;
  return {
    clean_title,
    title: clean_title,
    tags,
    energy_level,
    priority,
    scheduled_date,
    due_at,
    estimated_minutes,
    estimate_minutes: estimated_minutes,
    status: scheduled_date ? 'todo' : 'inbox',
    project_hint,
  };
}
