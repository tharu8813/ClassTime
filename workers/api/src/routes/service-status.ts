import { Hono } from 'hono';
import type { ServiceStatusResponse } from '../../../../packages/api-contract/src/index.ts';
import type { AppEnv } from '../context.ts';
import { systemDbContext } from '../db/context.ts';
import {
  listActiveServiceAnnouncements,
  listPublicComponents,
  listPublicIncidents,
  type ServiceIncidentUpdateRow,
} from '../db/service-status.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { publicRateLimit } from '../middleware/rate-limit.ts';
import { toServiceAnnouncement, toServiceComponent, toServiceIncident } from '../services/admin.ts';
import { isMaintenance } from '../services/maintenance.ts';
import { measuredComponent, mergeComponents, probeExternal, statusFromProbe } from '../services/health-probes.ts';

export const serviceStatusRoutes = new Hono<AppEnv>();

/**
 * GET /v1/service-status — measured component status, visible incidents and active announcements.
 * Component status is measured on the request (services/health-probes.ts), not chosen by an operator;
 * an operator row can only mark a component as planned maintenance.
 */
serviceStatusRoutes.get('/v1/service-status', publicRateLimit, async (c) => {
  const sysCtx = systemDbContext(c);
  const maintenanceMode = await isMaintenance(sysCtx);

  let components = [] as ServiceStatusResponse['components'];
  let incidents = [] as ServiceStatusResponse['incidents'];
  let announcements = [] as ServiceStatusResponse['announcements'];
  let dbReachable = true;
  let operatorRows = [] as ServiceStatusResponse['components'];
  const started = Date.now();
  const external = probeExternal(c.env, c.get('deps'));

  try {
    const [rawComponents, rawIncidents, rawAnnouncements] = await Promise.all([
      listPublicComponents(sysCtx),
      listPublicIncidents(sysCtx),
      listActiveServiceAnnouncements(sysCtx),
    ]);

    operatorRows = rawComponents.map(toServiceComponent);

    const updatesByIncident = new Map<string, ServiceIncidentUpdateRow[]>();
    for (const u of rawIncidents.updates) {
      const list = updatesByIncident.get(u.incident_id) ?? [];
      list.push(u);
      updatesByIncident.set(u.incident_id, list);
    }
    incidents = rawIncidents.incidents.map((inc) => toServiceIncident(inc, updatesByIncident.get(inc.id) ?? []));

    announcements = rawAnnouncements.map((a) =>
      toServiceAnnouncement({
        ...a,
        status: 'published',
        updated_by: '',
        updated_at: isoTimestamp(a.starts_at),
      }),
    );
  } catch {
    dbReachable = false;
  }
  const dbMs = Date.now() - started;
  const checkedAt = Date.now();
  components = mergeComponents(
    [
      measuredComponent('api', 'operational', checkedAt),
      measuredComponent('database', statusFromProbe(dbReachable, dbMs), checkedAt),
      ...(await external),
    ],
    operatorRows,
  );

  let overallStatus: ServiceStatusResponse['overallStatus'] = 'operational';
  const activeIncidents = incidents.filter((inc) => inc.status !== 'resolved');
  if (maintenanceMode || components.some((comp) => comp.status === 'maintenance')) {
    overallStatus = 'maintenance';
  } else if (
    components.some((comp) => comp.status === 'outage') ||
    activeIncidents.some((inc) => inc.severity === 'critical')
  ) {
    overallStatus = 'outage';
  } else if (
    !dbReachable ||
    components.some((comp) => comp.status === 'degraded') ||
    activeIncidents.length > 0
  ) {
    overallStatus = 'degraded';
  }

  const data: ServiceStatusResponse = {
    overallStatus,
    maintenanceMode,
    components,
    incidents,
    announcements,
  };

  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ data }, 200);
});
