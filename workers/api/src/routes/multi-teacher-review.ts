import { readRestoreOperations, restoreFilter } from '../db/restore-operations.ts';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { ApiError } from '../errors.ts';
import { dbContext } from '../db/context.ts';
import { adminChallengeStore } from '../db/admin-email-challenge.ts';
import { teacherBridge } from '../db/teacher-bridge.ts';
import { readJsonBody } from '../http/body.ts';
import { parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { issueAdminChallenge, verifyAdminChallenge, type AdminChallengePorts } from '../services/admin-email-challenge.ts';

export interface ReviewRouteOptions {
  enabled: boolean;
  secretHex: string;
  // The request DbContext is passed so a deployed adapter can reuse the gated mailer.
  send: (input: Parameters<AdminChallengePorts['send']>[0], ctx: ReturnType<typeof dbContext>) => Promise<boolean>;
}

/**
 * Candidate HTTP endpoints, NOT registered by createApp or the Worker entrypoint.
 * Only the disposable test app mounts this factory. Production enablement
 * requires promotion of the review SQL, shared mail budget, real Auth checks,
 * OpenAPI and full permission-cutover review. No request can enable these routes.
 */
export function createMultiTeacherReviewRoutes(options: ReviewRouteOptions): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const prefix = '/v1/multi-teacher';
  const empty = z.strictObject({});
  const decision = z.strictObject({decision:z.enum(['approved','rejected'])});
  const teacherStatus = z.strictObject({status:z.enum(['active','suspended','revoked'])});
  const roster = z.strictObject({cursor:z.string().uuid().transform(v=>v.toLowerCase()).optional()});
  const search = z.strictObject({query:z.string().trim().min(2).max(80).refine(v=>!/[\u0000-\u001f\u007f@]/.test(v))});
  const invite = z.strictObject({teacherId:z.string().uuid().transform(v=>v.toLowerCase())});
  const respond = z.strictObject({decision:z.enum(['accepted','declined'])});
  // Incorrect strings (within the body limit) reach the durable attempt counter.
  const verify = z.strictObject({challengeId:z.string().uuid().transform(v=>v.toLowerCase()),code:z.string().max(128)});

  router.use(prefix+'/*', async (c,next)=>{
    c.header('Cache-Control','no-store');
    if(options.enabled!==true) throw new ApiError('not_found');
    await next();
  }, requireAuth({liveSession:true}), userRateLimit);

  router.post(prefix+'/admin/email/issue',async c=>{
    await readJsonBody(c,empty,1024);
    const data=await issueAdminChallenge(c.get('auth'),{
      enabled:options.enabled,secretHex:options.secretHex,
      store:adminChallengeStore(dbContext(c)),send:input=>options.send(input,dbContext(c)),
    });
    return c.json({data},200);
  });
  router.post(prefix+'/admin/email/verify',async c=>{
    const body=await readJsonBody(c,verify,1024);
    const verified=await verifyAdminChallenge(c.get('auth'),{
      enabled:options.enabled,secretHex:options.secretHex,
      store:adminChallengeStore(dbContext(c)),send:input=>options.send(input,dbContext(c)),
    },body.challengeId,body.code);
    return c.json({data:{verified}},200);
  });
  router.post(prefix+'/application',async c=>{
    await readJsonBody(c,empty,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'request'})},200);
  });
  router.get(prefix+'/application',async c=>
    c.json({data:await teacherBridge(dbContext(c),{action:'my_status'})},200));
  router.post(prefix+'/admin/restores/list',async c=>{
    const filter=await readJsonBody(c,restoreFilter,1024);
    return c.json({data:await readRestoreOperations(dbContext(c),filter)},200);
  });
  router.get(prefix+'/admin/restores/:jobId',async c=>{
    const jobId=parseUuidParam(c.req.param('jobId'),'jobId');
    return c.json({data:await readRestoreOperations(dbContext(c),{},jobId)},200);
  });
  router.get(prefix+'/admin/applications',async c=>
    c.json({data:await teacherBridge(dbContext(c),{action:'applications'})},200));
  router.post(prefix+'/admin/applications/:applicationId/decision',async c=>{
    const entityId=parseUuidParam(c.req.param('applicationId'),'applicationId');
    const body=await readJsonBody(c,decision,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'decide',entityId,value:body.decision})},200);
  });
  router.get(prefix+'/admin/email/status',async c=>
    c.json({data:await teacherBridge(dbContext(c),{action:'admin_proof'})},200));
  router.post(prefix+'/admin/teachers/list',async c=>{
    const body=await readJsonBody(c,z.strictObject({
      cursor:z.string().uuid().transform(v=>v.toLowerCase()).optional(),
      status:z.enum(['pending','active','rejected','suspended','revoked','awaiting_review','withdrawn']).optional(),
      query:z.string().trim().max(80).refine(v=>!/[\u0000-\u001f\u007f@]/.test(v)),
    }),2048);
    return c.json({data:await teacherBridge(dbContext(c),{
      action:'admin_roster',entityId:body.cursor??null,value:JSON.stringify({query:body.query,status:body.status}),
    })},200);
  });
  router.get(prefix+'/admin/teachers/:teacherId',async c=>{
    const targetId=parseUuidParam(c.req.param('teacherId'),'teacherId');
    return c.json({data:await teacherBridge(dbContext(c),{action:'admin_detail',targetId})},200);
  });
  router.patch(prefix+'/admin/teachers/:teacherId/status',async c=>{
    const targetId=parseUuidParam(c.req.param('teacherId'),'teacherId');
    const body=await readJsonBody(c,teacherStatus,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'teacher_status',targetId,value:body.status})},200);
  });
  router.post(prefix+'/courses/:courseId/teachers/list',async c=>{
    const entityId=parseUuidParam(c.req.param('courseId'),'courseId');
    const body=await readJsonBody(c,roster,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'course_roster',entityId,value:body.cursor??null})},200);
  });
  // POST keeps the search string out of URL and access logs.
  router.post(prefix+'/courses/:courseId/teachers/search',async c=>{
    const entityId=parseUuidParam(c.req.param('courseId'),'courseId');
    const body=await readJsonBody(c,search,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'search_teachers',entityId,value:body.query})},200);
  });
  router.post(prefix+'/courses/:courseId/invitations',async c=>{
    const entityId=parseUuidParam(c.req.param('courseId'),'courseId');
    const body=await readJsonBody(c,invite,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'invite',entityId,targetId:body.teacherId})},200);
  });
  router.get(prefix+'/invitations',async c=>
    c.json({data:await teacherBridge(dbContext(c),{action:'inbox'})},200));
  router.post(prefix+'/invitations/:invitationId/response',async c=>{
    const entityId=parseUuidParam(c.req.param('invitationId'),'invitationId');
    const body=await readJsonBody(c,respond,1024);
    return c.json({data:await teacherBridge(dbContext(c),{action:'respond',entityId,value:body.decision})},200);
  });
  router.delete(prefix+'/invitations/:invitationId',async c=>{
    const entityId=parseUuidParam(c.req.param('invitationId'),'invitationId');
    return c.json({data:await teacherBridge(dbContext(c),{action:'end',entityId})},200);
  });
  return router;
}
