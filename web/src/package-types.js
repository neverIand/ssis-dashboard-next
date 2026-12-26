// The names of the Visual Studio toolbox for the types that a package file holds, by the last part of the type's name.
const names = {
  SEQUENCE: 'Sequence Container', FORLOOP: 'For Loop Container', FOREACHLOOP: 'Foreach Loop Container',
  Pipeline: 'Data Flow Task', ExecuteSQLTask: 'Execute SQL Task', ExecutePackageTask: 'Execute Package Task',
  ExecuteProcess: 'Execute Process Task', ExpressionTask: 'Expression Task', ScriptTask: 'Script Task',
  FileSystemTask: 'File System Task', FtpTask: 'FTP Task', WebServiceTask: 'Web Service Task', XMLTask: 'XML Task',
  SendMailTask: 'Send Mail Task', MessageQueueTask: 'Message Queue Task', BulkInsertTask: 'Bulk Insert Task',
  DataProfilingTask: 'Data Profiling Task', CdcControlTask: 'CDC Control Task',
  ASExecuteDDLTask: 'Analysis Services Execute DDL Task', DTSProcessingTask: 'Analysis Services Processing Task',
  DMQueryTask: 'Data Mining Query Task',
  WmiDataReaderTask: 'WMI Data Reader Task', WmiEventWatcherTask: 'WMI Event Watcher Task',
  HadoopFileSystemTask: 'Hadoop File System Task', HadoopHiveTask: 'Hadoop Hive Task', HadoopPigTask: 'Hadoop Pig Task',
  DbMaintenanceBackupTask: 'Back Up Database Task', DbMaintenanceCheckIntegrityTask: 'Check Database Integrity Task',
  DbMaintenanceExecuteAgentJobTask: 'Execute SQL Server Agent Job Task', DbMaintenanceTSQLExecuteTask: 'Execute T-SQL Statement Task',
  DbMaintenanceHistoryCleanupTask: 'History Cleanup Task', DbMaintenanceFileCleanupTask: 'Maintenance Cleanup Task',
  DbMaintenanceNotifyOperatorTask: 'Notify Operator Task', DbMaintenanceReindexTask: 'Rebuild Index Task',
  DbMaintenanceDefragmentIndexTask: 'Reorganize Index Task', DbMaintenanceShrinkTask: 'Shrink Database Task',
  DbMaintenanceUpdateStatisticsTask: 'Update Statistics Task',
  TransferDatabaseTask: 'Transfer Database Task', TransferErrorMessagesTask: 'Transfer Error Messages Task',
  TransferJobsTask: 'Transfer Jobs Task', TransferLoginsTask: 'Transfer Logins Task',
  TransferStoredProceduresTask: 'Transfer Master Stored Procedures Task', TransferSqlServerObjectsTask: 'Transfer SQL Server Objects Task',
};
const kinds = { SEQUENCE: 'sequence', FORLOOP: 'loop', FOREACHLOOP: 'loop', Pipeline: 'flow', ExecuteSQLTask: 'sql',
  ExecutePackageTask: 'package', ExpressionTask: 'expression', ScriptTask: 'script' };

// A type is written as Microsoft.ScriptTask, STOCK:FORLOOP or, in older files, SSIS.Pipeline.4 or the full name of a class
// and its assembly. Any other, such as Contoso.ScriptTask, goes by what the file says, up to the assembly. `kind` chooses
// the icon.
const known = /^(Microsoft\.|Attunity\.|SSIS\.|STOCK:)|^[^.:]+$/;
export function typeOf(written) {
  const type = written.split(',')[0].trim(), key = known.test(type) ? type.replace(/\.\d+$/, '').split(/[.:]/).at(-1) : '';
  return { name: Object.hasOwn(names, key) ? names[key] : type || 'Type not in the file',
    kind: Object.hasOwn(kinds, key) ? kinds[key] : 'task' };
}
