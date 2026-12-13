'use strict';

// Emits unapproved review artifacts only. No network, DB connection,
// secrets, CLI invocation, or approval mechanism.
const fs=require('node:fs');
const path=require('node:path');
const {checkCandidate}=require('./check-online-release-sql.cjs');
const root=path.resolve(__dirname,'..');
const readLocal=file=>fs.readFileSync(path.join(root,file));
const inventoryPath='docs/backend/ONLINE_RELEASE_SQL.json';
const pre='supabase/review/promotion-candidates/online_populated_before.sql';
const post='supabase/review/promotion-candidates/online_populated_after.sql';

// This is a minimal prerequisite check, not a write fence or permission to
// migrate. Hosted writer inventory, backups and independent approval remain
// required. Do not silently disable flags or change existing account roles.
const gate=[
  'DO $online_candidate_guard$',
  'BEGIN',
  "  IF to_regclass('private.classroom_owner') IS NULL",
  "     OR to_regclass('private.multi_teacher_promotion') IS NOT NULL",
  "     OR EXISTS (SELECT 1 FROM public.service_feature_flags",
  "       WHERE code IN ('email_dispatch','automatic_storage_cleanup') AND enabled)",
  "  THEN RAISE EXCEPTION 'Online candidate requires reviewed baseline and disabled dispatch/cleanup'; END IF;",
  'END $online_candidate_guard$;',
  '',
].join('\n');

function build(candidate,read,versioned) {
  // Read and verify the exact same bytes, not a second mutable file read.
  // Pending migrations are prerequisites, not replayed.
  const bytes=new Map();
  const pinnedRead=file=>{
    if(!bytes.has(file))bytes.set(file,Buffer.from(read(file)));
    return bytes.get(file);
  };
  checkCandidate(candidate,pinnedRead);
  const inputs=[...candidate.disposableReview,candidate.separateQuotaReview,
    candidate.separateCollectorReview,candidate.separatePromotionReview];
  const sql=file=>pinnedRead(file).toString('utf8').replace(/\r\n/g,'\n').trimEnd()+'\n';
  const parts=[
    versioned
      ?'-- UNAPPROVED VERSIONED SCHEMA CANDIDATE: disposable rehearsal only; never deploy.\n'
      :'-- REVIEW ONLY: disposable synthetic populated fixture; never a hosted database.\n',
    '-- All four pending migrations are prerequisites; do not reapply them here.\n',
    '-- deploymentAuthorized=false; canRestore=false; no approval is created.\n',
    'BEGIN ISOLATION LEVEL REPEATABLE READ;\n',
  ];
  if(!versioned)parts.push('-- FIXTURE PRECONDITIONS\n',sql(pre));
  parts.push('-- BEGIN PINNED SCHEMA BODY\n',gate);
  for(const pin of inputs){
    parts.push('\n-- SOURCE: '+pin.path+' SHA-256 '+pin.sha256+'\n',sql(pin.path));
  }
  parts.push('-- END PINNED SCHEMA BODY\n');
  if(!versioned)parts.push('\n-- FIXTURE PRESERVATION CHECK\n',sql(post));
  parts.push(versioned?'COMMIT;\n':'ROLLBACK;\n');
  return parts.join('');
}
function buildReview(candidate,read=readLocal){return build(candidate,read,false);}
function buildVersionedCandidate(candidate,read=readLocal){return build(candidate,read,true);}
module.exports={buildReview,buildVersionedCandidate};
if(require.main===module){
  const args=process.argv.slice(2);
  if(args.length!==0&&(args.length!==1||args[0]!=='--versioned-review'))throw Error('Unexpected review builder arguments');
  const candidate=JSON.parse(readLocal(inventoryPath));
  process.stdout.write(args.length?buildVersionedCandidate(candidate):buildReview(candidate));
}
