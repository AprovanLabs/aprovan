// Five-field cron schedules: minute, hour, day of month, month, weekday.

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const NAMES: Record<number, string[]> = {
  3: 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' '),
  4: 'sun mon tue wed thu fri sat'.split(' '),
};

function field(text: string, i: number): Set<number> {
  const [min, max] = RANGES[i]!;
  const bad = () => new Error(`"${text}" is not valid in a cron schedule`);
  const num = (s: string): number => {
    const named = NAMES[i]?.indexOf(s.toLowerCase()) ?? -1;
    const n = named >= 0 ? named + min : /^\d{1,2}$/u.test(s) ? Number(s) : NaN;
    if (!(n >= min && n <= max)) throw bad();
    return n;
  };
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|\w+(?:-\w+)?)(?:\/(\d{1,2}))?$/u.exec(part);
    if (!m) throw bad();
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) throw bad();
    let [lo, hi] = [min, max];
    if (m[1] !== '*') {
      const [a, b] = m[1]!.split('-');
      lo = num(a!);
      hi = b !== undefined ? num(b) : m[2] !== undefined ? max : lo;
      if (lo > hi) throw bad();
    }
    for (let v = lo; v <= hi; v += step) out.add(i === 4 ? v % 7 : v);
  }
  return out;
}

const zones = new Map<string, Intl.DateTimeFormat>();
function zone(name: string): Intl.DateTimeFormat {
  let f = zones.get(name);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: name,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      });
    } catch {
      throw new Error(`"${name}" is not a time zone such as Europe/Paris`);
    }
    if (zones.size > 100) zones.clear();
    zones.set(name, f);
  }
  return f;
}

const MINUTE = 60_000;

/** The wall clock in a zone, as if it were UTC. */
function wall(at: number, name?: string): number {
  if (!name) return at;
  const p: Record<string, number> = {};
  for (const { type, value } of zone(name).formatToParts(at))
    p[type] = Number(value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
}

/** A parsed schedule. */
export function cron(expression: string, tz?: string) {
  const parts = expression.trim().split(/\s+/u);
  if (parts.length !== 5)
    throw new Error(
      'A cron schedule has five fields: minute hour day month weekday',
    );
  if (tz) zone(tz);
  const [minute, hour, day, month, weekday] = parts.map(field) as [
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
  ];
  // As in cron, either day field may match when both are restricted.
  const either = !parts[2]!.startsWith('*') && !parts[4]!.startsWith('*');
  const onDay = (d: Date): boolean => {
    const a = day.has(d.getUTCDate());
    const b = weekday.has(d.getUTCDay());
    return month.has(d.getUTCMonth() + 1) && (either ? a || b : a && b);
  };
  return {
    /** The first time after `after` that the schedule fires. */
    next(after: number): number | undefined {
      let at = Math.floor(after / MINUTE) * MINUTE + MINUTE;
      const end = at + 5 * 366 * 86_400_000;
      while (at < end) {
        const d = new Date(wall(at, tz));
        const left = 60 - d.getUTCMinutes();
        // Jumps stop short of midnight, which a clock change can move.
        const hours = 23 - d.getUTCHours() - (tz ? 2 : 0);
        if (!onDay(d)) at += (Math.max(0, hours) * 60 + left) * MINUTE;
        else if (!hour.has(d.getUTCHours()))
          at += (tz ? Math.min(left, 15) : left) * MINUTE;
        else if (!minute.has(d.getUTCMinutes())) at += MINUTE;
        else return at;
      }
      return undefined;
    },
  };
}
