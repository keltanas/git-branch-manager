import type { ReportItem } from './types';

export interface StatusCounts {
  ok: number;
  upToDate: number;
  skipped: number;
  failed: number;
  conflict: number;
  diverged: number;
  cancelled: number;
}

export function countStatuses(items: ReportItem[]): StatusCounts {
  const counts: StatusCounts = {
    ok: 0,
    upToDate: 0,
    skipped: 0,
    failed: 0,
    conflict: 0,
    diverged: 0,
    cancelled: 0,
  };
  for (const item of items) {
    switch (item.status) {
      case 'ok':
        counts.ok += 1;
        break;
      case 'up-to-date':
        counts.upToDate += 1;
        break;
      case 'skipped':
        counts.skipped += 1;
        break;
      case 'failed':
        counts.failed += 1;
        break;
      case 'conflict':
        counts.conflict += 1;
        break;
      case 'diverged':
        counts.diverged += 1;
        break;
      case 'cancelled':
        counts.cancelled += 1;
        break;
    }
  }
  return counts;
}
