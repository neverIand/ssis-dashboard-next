import assert from 'node:assert/strict';
import test from 'node:test';
import { typeOf } from '../src/package-types.js';

// What the SSIS 2022 runtime writes for each task and container it registers, with the name it gives them (26 December
// 2026); the runtime does not list Execute SQL. The tasks below that the toolbox does not offer have no name here.
const registered = [
  ['Microsoft.ExecuteSQLTask', 'Execute SQL Task'],
  ['Microsoft.Pipeline', 'Data Flow Task'],
  ['Microsoft.ExecutePackageTask', 'Execute Package Task'],
  ['Attunity.CdcControlTask', 'CDC Control Task'],
  ['Microsoft.ASExecuteDDLTask', 'Analysis Services Execute DDL Task'],
  ['Microsoft.DTSProcessingTask', 'Analysis Services Processing Task'],
  ['Microsoft.BulkInsertTask', 'Bulk Insert Task'],
  ['Microsoft.DataProfilingTask', 'Data Profiling Task'],
  ['Microsoft.DMQueryTask', 'Data Mining Query Task'],
  ['Microsoft.ExecuteProcess', 'Execute Process Task'],
  ['Microsoft.ExpressionTask', 'Expression Task'],
  ['Microsoft.FileSystemTask', 'File System Task'],
  ['Microsoft.FtpTask', 'FTP Task'],
  ['HadoopFileSystemTask', 'Hadoop File System Task'],
  ['HadoopHiveTask', 'Hadoop Hive Task'],
  ['HadoopPigTask', 'Hadoop Pig Task'],
  ['Microsoft.DbMaintenanceBackupTask', 'Back Up Database Task'],
  ['Microsoft.DbMaintenanceCheckIntegrityTask', 'Check Database Integrity Task'],
  ['Microsoft.DbMaintenanceDefragmentIndexTask', 'Reorganize Index Task'],
  ['Microsoft.DbMaintenanceExecuteAgentJobTask', 'Execute SQL Server Agent Job Task'],
  ['Microsoft.DbMaintenanceFileCleanupTask', 'Maintenance Cleanup Task'],
  ['Microsoft.DbMaintenanceHistoryCleanupTask', 'History Cleanup Task'],
  ['Microsoft.DbMaintenanceNotifyOperatorTask', 'Notify Operator Task'],
  ['Microsoft.DbMaintenanceReindexTask', 'Rebuild Index Task'],
  ['Microsoft.DbMaintenanceShrinkTask', 'Shrink Database Task'],
  ['Microsoft.DbMaintenanceTSQLExecuteTask', 'Execute T-SQL Statement Task'],
  ['Microsoft.DbMaintenanceUpdateStatisticsTask', 'Update Statistics Task'],
  ['Microsoft.MessageQueueTask', 'Message Queue Task'],
  ['Microsoft.ScriptTask', 'Script Task'],
  ['Microsoft.SendMailTask', 'Send Mail Task'],
  ['Microsoft.TransferDatabaseTask', 'Transfer Database Task'],
  ['Microsoft.TransferErrorMessagesTask', 'Transfer Error Messages Task'],
  ['Microsoft.TransferJobsTask', 'Transfer Jobs Task'],
  ['Microsoft.TransferLoginsTask', 'Transfer Logins Task'],
  ['Microsoft.TransferSqlServerObjectsTask', 'Transfer SQL Server Objects Task'],
  ['Microsoft.TransferStoredProceduresTask', 'Transfer Master Stored Procedures Task'],
  ['Microsoft.WebServiceTask', 'Web Service Task'],
  ['Microsoft.WmiDataReaderTask', 'WMI Data Reader Task'],
  ['Microsoft.WmiEventWatcherTask', 'WMI Event Watcher Task'],
  ['Microsoft.XMLTask', 'XML Task'],
  ['STOCK:SEQUENCE', 'Sequence Container'],
  ['STOCK:FORLOOP', 'For Loop Container'],
  ['STOCK:FOREACHLOOP', 'Foreach Loop Container'],
];
const elsewhere = [
  'Microsoft.ReplacementTask',
  'Microsoft.TraceStartScriptTask',
  'Microsoft.UpdateRowCountsTask',
  'Microsoft.ResetRowCountsTask',
  'Microsoft.FileAccessTask',
  'Microsoft.ReportingTask',
  'Microsoft.SubPlanPostExecuteTask',
  'Microsoft.CacheWindowMaintainanceTask',
  'Microsoft.GenerateTSQLPackageTask',
  'Microsoft.TransferObjectsTask',
];

test('every type of the toolbox goes by its name there, others by what the file says', () => {
  for (const [type, name] of registered) assert.equal(typeOf(type).name, name);
  assert.equal(new Set(registered.map(([, name]) => name)).size, registered.length);
  for (const type of [...elsewhere, 'Contoso.CopyTask', 'constructor']) assert.deepEqual(typeOf(type), { name: type, kind: 'task' });
  assert.equal(typeOf('').name, 'Type not in the file');
  // Another maker's type may end like one of the toolbox.
  for (const type of ['Contoso.ExecuteSQLTask', 'Contoso.Pipeline']) assert.deepEqual(typeOf(`${type}, Contoso.Tasks`), { name: type, kind: 'task' });
});

test('older files name a class and its assembly, or a version', () => {
  const written = 'Microsoft.SqlServer.Dts.Tasks.ExecuteSQLTask.ExecuteSQLTask, Microsoft.SqlServer.SQLTask, Version=12.0.0.0, Culture=neutral';
  assert.deepEqual(typeOf(written), { name: 'Execute SQL Task', kind: 'sql' });
  assert.deepEqual(typeOf('SSIS.Pipeline.4'), { name: 'Data Flow Task', kind: 'flow' });
  assert.deepEqual(typeOf('SSIS.ExecutePackageTask.4'), { name: 'Execute Package Task', kind: 'package' });
  assert.equal(typeOf('Contoso.Tasks.CopyTask, Contoso.Tasks, Version=1.0.0.0').name, 'Contoso.Tasks.CopyTask');
  for (const [type, name] of [
    ['Attunity.SqlServer.CDCControlTask.CdcControlTask, Attunity.SqlServer.CDCControlTask', 'CDC Control Task'],
    ['Microsoft.DataTransformationServices.Tasks.DTSProcessingTask.ASExecuteDDLTask, Microsoft.SqlServer.ASTasks',
      'Analysis Services Execute DDL Task'],
    ['Microsoft.DataTransformationServices.Tasks.DTSProcessingTask.DTSProcessingTask, Microsoft.SqlServer.ASTasks',
      'Analysis Services Processing Task'],
    ['Microsoft.SqlServer.Dts.Tasks.BulkInsertTask.BulkInsertTask, Microsoft.SqlServer.BulkInsertTask', 'Bulk Insert Task'],
    ['Microsoft.SqlServer.Dts.Tasks.DataProfilingTask.DataProfilingTask, Microsoft.SqlServer.DataProfilingTask',
      'Data Profiling Task'],
    ['Microsoft.SqlServer.Dts.Tasks.DMQueryTask.DMQueryTask, Microsoft.SqlServer.DMQueryTask', 'Data Mining Query Task'],
    ['Microsoft.SqlServer.Dts.Tasks.ExecuteProcess.ExecuteProcess, Microsoft.SqlServer.ExecProcTask', 'Execute Process Task'],
    ['Microsoft.SqlServer.Dts.Tasks.ExpressionTask.ExpressionTask, Microsoft.SqlServer.ExpressionTask', 'Expression Task'],
    ['Microsoft.SqlServer.Dts.Tasks.FileSystemTask.FileSystemTask, Microsoft.SqlServer.FileSystemTask', 'File System Task'],
    ['Microsoft.SqlServer.Dts.Tasks.FtpTask.FtpTask, Microsoft.SqlServer.FtpTask', 'FTP Task'],
    ['Microsoft.SqlServer.IntegrationService.HadoopTasks.Tasks.HadoopFileSystemTask, Microsoft.SqlServer.IntegrationService.HadoopTasks',
      'Hadoop File System Task'],
    ['Microsoft.SqlServer.IntegrationService.HadoopTasks.Tasks.HadoopHiveTask, Microsoft.SqlServer.IntegrationService.HadoopTasks',
      'Hadoop Hive Task'],
    ['Microsoft.SqlServer.IntegrationService.HadoopTasks.Tasks.HadoopPigTask, Microsoft.SqlServer.IntegrationService.HadoopTasks',
      'Hadoop Pig Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceBackupTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Back Up Database Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceCheckIntegrityTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Check Database Integrity Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceDefragmentIndexTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Reorganize Index Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceExecuteAgentJobTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Execute SQL Server Agent Job Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceFileCleanupTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Maintenance Cleanup Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceHistoryCleanupTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'History Cleanup Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceNotifyOperatorTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Notify Operator Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceReindexTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Rebuild Index Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceShrinkTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Shrink Database Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceTSQLExecuteTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Execute T-SQL Statement Task'],
    ['Microsoft.SqlServer.Management.DatabaseMaintenance.DbMaintenanceUpdateStatisticsTask, Microsoft.SqlServer.MaintenancePlanTasks',
      'Update Statistics Task'],
    ['Microsoft.SqlServer.Dts.Tasks.MessageQueueTask.MessageQueueTask, Microsoft.SqlServer.MSMQTask', 'Message Queue Task'],
    ['Microsoft.SqlServer.Dts.Tasks.ScriptTask.ScriptTask, Microsoft.SqlServer.ScriptTask', 'Script Task'],
    ['Microsoft.SqlServer.Dts.Tasks.SendMailTask.SendMailTask, Microsoft.SqlServer.SendMailTask', 'Send Mail Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferDatabaseTask.TransferDatabaseTask, Microsoft.SqlServer.TransferDatabasesTask',
      'Transfer Database Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferErrorMessagesTask.TransferErrorMessagesTask, Microsoft.SqlServer.TransferErrorMessagesTask',
      'Transfer Error Messages Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferJobsTask.TransferJobsTask, Microsoft.SqlServer.TransferJobsTask', 'Transfer Jobs Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferLoginsTask.TransferLoginsTask, Microsoft.SqlServer.TransferLoginsTask',
      'Transfer Logins Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferSqlServerObjectsTask.TransferSqlServerObjectsTask, Microsoft.SqlServer.TransferSqlServerObjectsTask',
      'Transfer SQL Server Objects Task'],
    ['Microsoft.SqlServer.Dts.Tasks.TransferStoredProceduresTask.TransferStoredProceduresTask, Microsoft.SqlServer.TransferStoredProceduresTask',
      'Transfer Master Stored Procedures Task'],
    ['Microsoft.SqlServer.Dts.Tasks.WebServiceTask.WebServiceTask, Microsoft.SqlServer.WebServiceTask', 'Web Service Task'],
    ['Microsoft.SqlServer.Dts.Tasks.WmiDataReaderTask.WmiDataReaderTask, Microsoft.SqlServer.WMIDRTask', 'WMI Data Reader Task'],
    ['Microsoft.SqlServer.Dts.Tasks.WmiEventWatcherTask.WmiEventWatcherTask, Microsoft.SqlServer.WMIEWTask',
      'WMI Event Watcher Task'],
    ['Microsoft.SqlServer.Dts.Tasks.XMLTask.XMLTask, Microsoft.SqlServer.XMLTask', 'XML Task'],
  ]) assert.equal(typeOf(type).name, name);
});

test('containers and the common tasks have an icon of their own', () => {
  const kinds = ['STOCK:SEQUENCE', 'STOCK:FORLOOP', 'STOCK:FOREACHLOOP', 'Microsoft.Pipeline', 'Microsoft.ExecuteSQLTask', 'Microsoft.ScriptTask']
    .map(type => typeOf(type).kind);
  assert.deepEqual(kinds, ['sequence', 'loop', 'loop', 'flow', 'sql', 'script']);
});
