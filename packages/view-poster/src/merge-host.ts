import type { HostImplementation } from '@unidocs/view-client';
import type { RecoveryResult, RecoveryRpcContracts } from '@unidocs/protocol-platform';
export type {
  RecoveryDigest, RecoveryRecordRef, RecoveryVersionIdentity, RecoveryResult,
  RecoverySourceRecord, RecoveryMergeRecord, RecoveryIntentRecord, RecoveryRecord,
  RecoveryHandoff, RecoveryMergeReceipt,
} from '@unidocs/protocol-platform';

export type RecoveryHost = {
  [K in keyof RecoveryRpcContracts as K extends `host.${infer Method}` ? Method : never]:
    (request: RecoveryRpcContracts[K]['request']) => Promise<RecoveryRpcContracts[K]['response']>;
};
export type MergeCommitHost = Pick<HostImplementation, 'storeBlob' | 'commitVersion'>;
export function recoveryHost(host: HostImplementation): RecoveryHost {
  const methods = ['retainRecovery', 'loadRecovery', 'listRecoveries', 'queryRecoveryLatest', 'prepareRecoveryReopen', 'saveRecoveryMerge', 'releaseRecovery'] as const;
  if (methods.some(method => typeof host[method] !== 'function')) throw new Error('当前 Host 不支持安全合并恢复，请保留恢复包。');
  return host as HostImplementation & RecoveryHost;
}
export class RecoveryFailure extends Error { constructor(readonly code: string, message: string) { super(message); } }
export function recoveryValue<T>(result: RecoveryResult<T>): T { if (!result.ok) throw new RecoveryFailure(result.code, result.message); return result.value; }
