'use strict';

// Emits a review-only rollback transaction, NOT a production migration.
// No network, DB connection, secret, CLI invocation, or approval mechanism.
const fs=require('node:fs');
const path=require('node:path');
const {checkCandidate}=require('./check-online-release-sql.cjs');
const root=path.resolve(__dirname,'..');
const readLocal=file=>fs.readFileSync(path.join(root,file));
const inventoryPath='docs/backend/ONLINE_RELEASE_SQL.json';
const pre='supabase/review/promotion-candidates/online_populated_before.sql';
const post='supabase/review/promotion-candidates/online_populated_after.sql';

function buildReview(candidate,read=readLocal) {
  // Use the exact bytes verified in this invocation, not a second mutable
  // read after checking. Pending migrations are prerequisites, not replayed.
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
    '-- REVIEW ONLY: disposable synthetic populated fixture; never a hosted database.\n',
    '-- All four pending migrations are prerequisites; do not reapply them here.\n',
    '-- deploymentAuthorized=false; canRestore=false; no approval is created.\n',
    'BEGIN ISOLATION LEVEL REPEATABLE READ;\n',
    '-- FIXTURE PRECONDITIONS\n',sql(pre),
  ];
  for(const pin of inputs) {
    parts.push('\n-- SOURCE: '+pin.path+' SHA-256 '+pin.sha256+'\n',sql(pin.path));
  }
  parts.push('\n-- FIXTURE PRESERVATION CHECK\n',sql(post),'ROLLBACK;\n');
  return parts.join('');
}
module.exports={buildReview};
if(require.main===module){
  if(process.argv.length!==2)throw Error('Review builder takes no arguments');
  process.stdout.write(buildReview(JSON.parse(readLocal(inventoryPath))));
}
