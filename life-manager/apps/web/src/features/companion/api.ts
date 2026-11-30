/** Companion bindings (`/api/companion/*`): Frieren's proactive nudges. */
import { apiGet, apiPost, unwrapList } from '../../shared/api/http';

export interface CompanionNudgeRecord {
  id: string;
  category?: string;
  title: string;
  message: string;
  route?: string;
  entity_id?: string | null;
}

export async function listCompanionNudges(): Promise<CompanionNudgeRecord[]> {
  const res = await apiGet<any>('/api/companion/nudges');
  return unwrapList<CompanionNudgeRecord>(res, ['nudges', 'active_nudges']);
}

export function dismissCompanionNudge(nudgeId: string): Promise<any> {
  return apiPost(`/api/companion/nudges/${encodeURIComponent(nudgeId)}/dismiss`, {});
}
