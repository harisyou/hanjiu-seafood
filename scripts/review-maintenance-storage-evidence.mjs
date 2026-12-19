import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Validate a projection of source records reviewed by the Owner. This tool
// does not authenticate the provenance of a locally supplied JSON file.
export function correlateStorageEvidence(report, evidence) {
  const fail = reason => ({result:'FAIL',reason});
  const pending = reason => ({result:'AWAITING_SERVER_EVIDENCE',reason});
  const attempt = report?.storage?.activeUploadAttempt;
  const uploads = report?.http?.filter(event=>event.probe==='service-role Storage upload') ?? [];
  const upload = uploads[0];
  if (!attempt || uploads.length!==1 || upload.status!==500 || upload.structure!=='json_object' ||
      !upload.fields?.some(field=>field.path==='root' && field.code==='DatabaseError')) return fail('unexpected_client_evidence');
  const {gateway,storage,audit} = evidence ?? {};
  if (!gateway || !storage || !audit?.enabled || !audit?.disabled)
    return pending('source_records_missing_or_expired');
  if (![gateway,storage,audit.enabled,audit.disabled].every(record=>
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(record.recordId??'')))
    return pending('source_record_identifiers_missing');
  const path = '/storage/v1/object/product-images/'+attempt.objectPath;
  if (!/^[a-f0-9]{32}$/.test(report.runId??'') ||
      attempt.objectPath!=='maintenance-tests/'+report.runId+'/blocked.txt' ||
      upload.objectPath!==attempt.objectPath || gateway.path!==path || storage.path!==path)
    return fail('object_path_mismatch');
  const id = upload.requestIds?.['sb-request-id'] ?? upload.requestIds?.['x-request-id'];
  if (!id || gateway.requestId!==id || storage.requestId!==id ||
      gateway.method!=='POST' || storage.method!=='POST' ||
      gateway.status!==500 || storage.status!==500 || gateway.role!=='service_role')
    return fail('request_correlation_mismatch');
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(report.origin??'') ||
      gateway.origin!==report.origin || storage.origin!==report.origin || audit.origin!==report.origin)
    return fail('project_mismatch');
  const {enabled,disabled}=audit;
  if (!report.operationId || attempt.operationId!==report.operationId ||
      upload.operationId!==report.operationId || enabled.operationId!==report.operationId ||
      !/^[1-9]\d*$/.test(attempt.expectedMaintenanceVersion??'') ||
      upload.expectedMaintenanceVersion!==attempt.expectedMaintenanceVersion ||
      enabled.newVersion!==attempt.expectedMaintenanceVersion ||
      enabled.oldVersion!==String(BigInt(enabled.newVersion)-1n) ||
      disabled.oldVersion!==enabled.newVersion ||
      disabled.newVersion!==String(BigInt(disabled.oldVersion)+1n))
    return fail('operation_or_version_mismatch');
  const times=[enabled.time,gateway.time,storage.time,disabled.time];
  if (!times.every(time=>typeof time==='string' && time.endsWith('Z') && Number.isFinite(Date.parse(time))))
    return fail('server_time_missing');
  const [start,edge,service,end]=times.map(time=>Date.parse(time));
  if (start>=end || edge<start || edge>end || service<start || service>end)
    return fail('outside_server_maintenance_window');
  if (!storage.originalError) return pending('request_bound_database_error_missing');
  const {sqlstate,message,context}=storage.originalError;
  if (sqlstate!=='55000' || message!=='maintenance_mode_active' ||
      !/^PL\/pgSQL function (?:maintenance_private\.)?storage_object_guard\(\) line \d+ at RAISE$/.test(context??''))
    return fail('wrong_database_error');
  return {result:'MATCH_REQUIRES_SOURCE_REVIEW',requestCorrelation:'MATCH',guardExecution:'MATCH'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [, , reportFile, evidenceFile] = process.argv;
    const report=JSON.parse(readFileSync(reportFile,'utf8'));
    const evidence=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const result=correlateStorageEvidence(report,evidence);
    console.log(JSON.stringify(result));
    if(result.result!=='MATCH_REQUIRES_SOURCE_REVIEW') process.exitCode=1;
  } catch {
    console.log(JSON.stringify({result:'FAIL',reason:'input_unreadable_or_invalid'}));
    process.exitCode=1;
  }
}
