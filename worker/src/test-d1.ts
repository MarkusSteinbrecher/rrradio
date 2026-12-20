/**
 * Minimal in-memory D1 stand-in for the worker tests. Dispatches on
 * statement identity — the SQL constants exported from reports.ts —
 * so an edited statement fails loudly here instead of silently
 * matching a stale string pattern. Test-only; never imported from the
 * deployed entry point.
 */
import { APP_STORE_SQL } from './appstore';
import { CONTACT_SQL } from './contact';
import { SQL } from './reports';

export interface FakeReportRow {
  id: string;
  station_id: string;
  station_name: string;
  stream_host: string;
  category: string;
  comment: string;
  platform: string;
  app_version: string;
  reason: string;
  status: string;
  resolution: string | null;
  created_at: string;
  resolved_at: string | null;
  github_issue: number | null;
  parent_id: string | null;
}

export interface FakeContactRow {
  id: string;
  station_id: string;
  station_name: string;
  message: string;
  contact: string;
  logo_url: string;
  titles_url: string;
  program_url: string;
  status: string;
  created_at: string;
  handled_at: string | null;
}

interface FakeResult {
  results: unknown[];
  success: true;
  meta: { changes: number };
}

export class FakeD1 {
  reports = new Map<string, FakeReportRow>();
  /** `${ip_hash}|${day}` → count */
  rate = new Map<string, number>();
  /** day → first downloads (app_store_downloads). */
  downloads = new Map<string, number>();
  /** Days stored before the per-country rows existed (detail = 0). */
  plainDays = new Set<string>();
  /** app_store_units rows. */
  units: Array<{ day: string; country: string; kind: string; units: number }> = [];
  /** station_contacts rows, newest last. */
  contacts: FakeContactRow[] = [];
  /** Simulates a D1 outage on the report INSERT path. */
  failInserts = false;

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql);
  }

  async batch(stmts: FakeStatement[]): Promise<FakeResult[]> {
    const out: FakeResult[] = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

export class FakeStatement {
  private binds: unknown[] = [];

  constructor(
    private readonly db: FakeD1,
    private readonly sql: string,
  ) {}

  bind(...args: unknown[]): this {
    this.binds = args;
    return this;
  }

  async first<T>(): Promise<T | null> {
    const { results } = await this.run();
    return (results[0] as T) ?? null;
  }

  async all(): Promise<FakeResult> {
    return this.run();
  }

  async run(): Promise<FakeResult> {
    const db = this.db;
    const b = this.binds;
    const result = (results: unknown[] = [], changes = 0): FakeResult => ({
      results,
      success: true,
      meta: { changes },
    });

    switch (this.sql) {
      case SQL.insertReport:
      case SQL.insertFollowUp: {
        if (db.failInserts) throw new Error('D1 unavailable');
        const [id, stationId, stationName, streamHost, category, comment, platform, appVersion, reason, createdAt, parentId] =
          b as string[];
        db.reports.set(id, {
          id,
          station_id: stationId,
          station_name: stationName,
          stream_host: streamHost,
          category,
          comment,
          platform,
          app_version: appVersion,
          reason,
          status: 'received',
          resolution: null,
          created_at: createdAt,
          resolved_at: null,
          github_issue: null,
          parent_id: parentId ?? null,
        });
        return result([], 1);
      }

      case SQL.upsertRate: {
        const [hash, day] = b as string[];
        const key = `${hash}|${day}`;
        const count = (db.rate.get(key) ?? 0) + 1;
        db.rate.set(key, count);
        return result([{ count }], 1);
      }

      case SQL.purgeResolvedReports: {
        const [cutoff] = b as string[];
        let changes = 0;
        for (const [id, row] of [...db.reports]) {
          if (row.status === 'resolved' && row.resolved_at !== null && row.resolved_at < cutoff) {
            db.reports.delete(id);
            changes++;
          }
        }
        return result([], changes);
      }

      case SQL.purgeOldReports: {
        const [cutoff] = b as string[];
        let changes = 0;
        for (const [id, row] of [...db.reports]) {
          if (row.created_at < cutoff) {
            db.reports.delete(id);
            changes++;
          }
        }
        return result([], changes);
      }

      case SQL.purgeRate: {
        const [day] = b as string[];
        let changes = 0;
        for (const key of [...db.rate.keys()]) {
          if (key.split('|')[1] < day) {
            db.rate.delete(key);
            changes++;
          }
        }
        return result([], changes);
      }

      case SQL.selectFamily: {
        const [id] = b as string[];
        return result(
          [...db.reports.values()]
            .filter((row) => row.id === id || row.parent_id === id)
            .map((row) => ({
              id: row.id,
              station_id: row.station_id,
              parent_id: row.parent_id,
              status: row.status,
              resolution: row.resolution,
              resolved_at: row.resolved_at,
            })),
        );
      }

      case SQL.resolveById:
      case SQL.resolveByStation:
      case SQL.resolveByStationCategory:
      case SQL.resolveByIssue: {
        const [resolution, resolvedAt, ghIssue, ...rest] = b as [string, string, number | null, ...unknown[]];
        const matches = (row: FakeReportRow): boolean => {
          if (row.status === 'resolved') return false;
          if (this.sql === SQL.resolveById) return row.id === rest[0];
          if (this.sql === SQL.resolveByStation) return row.station_id === rest[0];
          if (this.sql === SQL.resolveByStationCategory) {
            return row.station_id === rest[0] && row.category === rest[1];
          }
          return row.github_issue === rest[0];
        };
        let changes = 0;
        for (const row of db.reports.values()) {
          if (!matches(row)) continue;
          row.status = 'resolved';
          row.resolution = resolution;
          row.resolved_at = resolvedAt;
          row.github_issue = ghIssue ?? row.github_issue;
          changes++;
        }
        return result([], changes);
      }

      case SQL.confirmByStationCategory: {
        const [stationId, category] = b as string[];
        let changes = 0;
        for (const row of db.reports.values()) {
          if (row.station_id === stationId && row.category === category && row.status === 'received') {
            row.status = 'confirmed';
            changes++;
          }
        }
        return result([], changes);
      }

      case SQL.linkByStation: {
        const [ghIssue, stationId] = b as [number, string];
        let changes = 0;
        for (const row of db.reports.values()) {
          if (row.station_id === stationId && row.status !== 'resolved') {
            row.github_issue = ghIssue;
            changes++;
          }
        }
        return result([], changes);
      }

      case SQL.selectRecent:
      case SQL.selectRecentByStatus: {
        const byStatus = this.sql === SQL.selectRecentByStatus;
        const status = byStatus ? (b[0] as string) : null;
        const limit = (byStatus ? b[1] : b[0]) as number;
        const rows = [...db.reports.values()]
          .filter((r) => !status || r.status === status)
          .sort((a, z) => z.created_at.localeCompare(a.created_at))
          .slice(0, limit);
        return result(rows.map((r) => ({ ...r })));
      }

      case APP_STORE_SQL.selectDays: {
        const [first] = b as string[];
        return result(
          [...db.downloads.keys()].filter((day) => day >= first && !db.plainDays.has(day)).map((day) => ({ day })),
        );
      }

      case APP_STORE_SQL.upsertDay: {
        const [day, units] = b as [string, number];
        db.downloads.set(day, units);
        db.plainDays.delete(day);
        return result([], 1);
      }

      case APP_STORE_SQL.deleteUnits: {
        const [day] = b as [string];
        db.units = db.units.filter((u) => u.day !== day);
        return result([], 1);
      }

      case APP_STORE_SQL.insertUnits: {
        const [day, country, kind, units] = b as [string, string, string, number];
        db.units.push({ day, country, kind, units });
        return result([], 1);
      }

      case APP_STORE_SQL.selectTotal: {
        if (db.downloads.size === 0) return result([{ downloads: null, through: null }]);
        const days = [...db.downloads.keys()].sort();
        const downloads = [...db.downloads.values()].reduce((s, n) => s + n, 0);
        return result([{ downloads, through: days[days.length - 1] }]);
      }

      case APP_STORE_SQL.selectSince: {
        const days = db.units.filter((u) => u.units > 0).map((u) => u.day).sort();
        return result([{ since: days[0] ?? null }]);
      }

      case APP_STORE_SQL.selectKinds: {
        const sums = new Map<string, number>();
        for (const u of db.units) sums.set(u.kind, (sums.get(u.kind) ?? 0) + u.units);
        return result([...sums].map(([kind, units]) => ({ kind, units })));
      }

      case APP_STORE_SQL.selectPerDay: {
        const [since] = b as [string];
        const sums = new Map<string, { day: string; kind: string; units: number }>();
        for (const u of db.units) {
          if (u.day < since) continue;
          const key = `${u.day}|${u.kind}`;
          const row = sums.get(key) ?? { day: u.day, kind: u.kind, units: 0 };
          row.units += u.units;
          sums.set(key, row);
        }
        return result([...sums.values()]);
      }

      case APP_STORE_SQL.selectCountries: {
        const [limit] = b as [number];
        const sums = new Map<string, { country: string; downloads: number; redownloads: number }>();
        for (const u of db.units) {
          if (u.kind !== 'download' && u.kind !== 'redownload') continue;
          const row = sums.get(u.country) ?? { country: u.country, downloads: 0, redownloads: 0 };
          row[u.kind === 'download' ? 'downloads' : 'redownloads'] += u.units;
          sums.set(u.country, row);
        }
        const rows = [...sums.values()];
        rows.sort(
          (x, y) => y.downloads + y.redownloads - (x.downloads + x.redownloads) || x.country.localeCompare(y.country),
        );
        return result(rows.slice(0, limit));
      }

      case CONTACT_SQL.insert: {
        if (db.failInserts) throw new Error('D1 unavailable');
        const [id, stationId, stationName, message, contact, logoUrl, titlesUrl, programUrl, createdAt] = b as string[];
        db.contacts.push({
          id,
          station_id: stationId,
          station_name: stationName,
          message,
          contact,
          logo_url: logoUrl,
          titles_url: titlesUrl,
          program_url: programUrl,
          status: 'new',
          created_at: createdAt,
          handled_at: null,
        });
        return result([], 1);
      }

      case CONTACT_SQL.selectRecent:
      case CONTACT_SQL.selectRecentByStatus: {
        const byStatus = this.sql === CONTACT_SQL.selectRecentByStatus;
        const limit = Number(b[byStatus ? 1 : 0]);
        const rows = db.contacts
          .filter((row) => !byStatus || row.status === b[0])
          .sort((x, y) => y.created_at.localeCompare(x.created_at))
          .slice(0, limit);
        return result(rows);
      }

      case CONTACT_SQL.markHandled: {
        const [now, id] = b as string[];
        const row = db.contacts.find((r) => r.id === id && r.status !== 'handled');
        if (!row) return result([], 0);
        row.status = 'handled';
        row.handled_at = now;
        return result([], 1);
      }

      case CONTACT_SQL.purgeHandled: {
        const [cutoff] = b as string[];
        const before = db.contacts.length;
        db.contacts = db.contacts.filter(
          (r) => !(r.status === 'handled' && r.handled_at !== null && r.handled_at < cutoff),
        );
        return result([], before - db.contacts.length);
      }

      case CONTACT_SQL.purgeOld: {
        const [cutoff] = b as string[];
        const before = db.contacts.length;
        db.contacts = db.contacts.filter((r) => r.created_at >= cutoff);
        return result([], before - db.contacts.length);
      }

      default:
        throw new Error(`FakeD1: unrecognized statement: ${this.sql}`);
    }
  }
}
