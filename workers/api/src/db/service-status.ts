import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { inList } from './upstream.ts';

export interface ServiceComponentRow {
  code: string;
  name: string;
  status: 'unknown' | 'operational' | 'degraded' | 'outage' | 'maintenance';
  observed_at: string | null;
}

export interface ServiceIncidentRow {
  id: string;
  component_code: string;
  title: string;
  severity: 'minor' | 'major' | 'critical';
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  public_visible: boolean;
  opened_at: string;
  resolved_at: string | null;
}

export interface ServiceIncidentUpdateRow {
  id: string;
  incident_id: string;
  body: string;
  public_visible: boolean;
  created_at: string;
}

export interface ActiveServiceAnnouncementRow {
  id: string;
  title: string;
  body: string;
  audience: 'all' | 'student' | 'teacher' | 'institution';
  kind: 'general' | 'release' | 'maintenance' | 'security';
  starts_at: string;
  ends_at: string | null;
}

export async function listPublicComponents(ctx: SystemDbContext): Promise<ServiceComponentRow[]> {
  return privilegedDb(ctx).select<ServiceComponentRow>('service_components', {
    select: 'code,name,status,observed_at',
    order: 'code.asc',
  });
}

export async function listPublicIncidents(ctx: SystemDbContext): Promise<{
  incidents: ServiceIncidentRow[];
  updates: ServiceIncidentUpdateRow[];
}> {
  const incidents = await privilegedDb(ctx).select<ServiceIncidentRow>('service_incidents', {
    select: 'id,component_code,title,severity,status,public_visible,opened_at,resolved_at',
    public_visible: 'eq.true',
    order: 'opened_at.desc',
    limit: '20',
  });
  if (incidents.length === 0) return { incidents: [], updates: [] };

  const updates = await privilegedDb(ctx).select<ServiceIncidentUpdateRow>('service_incident_updates', {
    select: 'id,incident_id,body,public_visible,created_at',
    incident_id: inList(incidents.map((item) => item.id)),
    public_visible: 'eq.true',
    order: 'created_at.asc',
  });
  return { incidents, updates };
}

export async function listActiveServiceAnnouncements(ctx: SystemDbContext): Promise<ActiveServiceAnnouncementRow[]> {
  return privilegedDb(ctx).select<ActiveServiceAnnouncementRow>('active_service_announcements', {
    select: 'id,title,body,audience,kind,starts_at,ends_at',
    order: 'starts_at.desc',
    limit: '20',
  });
}
