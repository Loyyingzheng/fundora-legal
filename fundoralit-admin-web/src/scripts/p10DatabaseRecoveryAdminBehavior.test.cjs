const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const details = source.slice(source.indexOf('function refreshVisibleDiagnosticDetails('), source.indexOf('async function loadFeedbackDetail('));
const metrics = source.slice(source.indexOf('function databaseRecoveryMetricRows('), source.indexOf('function renderDiagnosticIssueItem('));
const requests = [];
const expanded = new Set();
const state = {user: {uid: 'admin-a'}, activeTab: 'feedback', feedbackView: 'SYSTEM_DIAGNOSTICS', diagnosticDetails: {}};
const ctx = vm.createContext({state, isItemExpanded: (_, id) => expanded.has(id), api: (id, options) => new Promise((resolve, reject) => { assert.equal(options?.dedupe,false, 'A refreshed generation must not reuse an old transport promise'); requests.push({id, resolve, reject}); }), API_PATHS: {feedback: {diagnosticDetail: id => id}}, rerenderScopedItem: () => true, render: () => {}, toFriendlyErrorMessage: e => e.message});
vm.runInContext(details + '\n' + metrics, ctx);
const load = ctx.loadDiagnosticDetail;
const refresh = ctx.refreshVisibleDiagnosticDetails;
const rows = (x) => JSON.parse(JSON.stringify(ctx.databaseRecoveryMetricRows(x)));
(async () => {
  const old = load('issue'); assert.equal(requests.length, 1);
  expanded.add('issue'); refresh({content:[{issueId:'issue'}]}); assert.equal(requests.length, 2);
  const fresh = state.diagnosticDetails.issue.promise;
  requests[1].resolve({databaseFailureEventCount:5, databaseUsersWithLatestLinkedRecovery:1, databaseFailureUserCount:1});
  await fresh; requests[0].resolve({databaseFailureEventCount:2, databaseUsersWithLatestLinkedRecovery:0}); await old;
  assert.equal(state.diagnosticDetails.issue.data.databaseFailureEventCount,5);
  assert.deepEqual(rows(state.diagnosticDetails.issue.data).slice(0,3), [['Database failure events',5],['Users with latest reported failure linked to verified recovery',1],['Users without linked recovery evidence',0]]);
  // A new failure/refresh must invalidate cached recovery counts.
  refresh({content:[{issueId:'issue'}]}); assert.equal(requests.length,3);
  assert.equal(state.diagnosticDetails.issue.stale,true);
  const retry = state.diagnosticDetails.issue.promise; requests[2].reject(Error('offline')); await assert.rejects(retry);
  assert.equal(state.diagnosticDetails.issue.stale,true); assert.equal(state.diagnosticDetails.issue.error,'offline');
  // Mutation supersedes in-flight detail request.
  const pending=load('issue',{force:true}); state.diagnosticDetails.issue={data:{status:'RESOLVED'},loading:false}; requests[3].resolve({status:'OPEN'}); await pending;
  assert.equal(state.diagnosticDetails.issue.data.status,'RESOLVED');
  // Account change discards old owner's response, never repopulates cleared data.
  const account=load('other'); state.user={uid:'admin-b'}; state.diagnosticDetails={}; requests[4].resolve({latestUserEmail:'old-account'}); await account; assert.equal(state.diagnosticDetails.other,undefined);
  // Old backend missing recovery fields remains unknown, not zero.
  assert.equal(rows({databaseFailureEventCount:5}).length,2);
  assert.equal(rows({}).length,0);
  assert.equal(rows({databaseFailureEventCount:5,databaseUsersWithLatestLinkedRecovery:2,databaseFailureUserCount:1}).some(x=>x[0]==='Users without linked recovery evidence'),false);
  console.log('PASS actual Admin request-generation / owner isolation / recovery count rendering behavior');
})().catch(e=>{console.error(e);process.exitCode=1});
