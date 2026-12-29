// One recent import per page, scoped to its account. Never retain request bodies,
// signed URLs, file names, exception messages or credentials.
let host = '浏览器';
const token = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(v) ? v : '未知';
export function identifyBackupHost(info: Record<string, unknown>) {
  host = `APK ${token(info.applicationId)} ${token(info.versionName)}(${Number(info.versionCode)||'?'}) 渠道=${token(info.channel)} bridge=${Number(info.bridge)||'?'}`;
}

const reasons: Record<string,string> = {
  backup_stalled:'连续120秒无进度', backup_part_invalid:'分片大小不符', backup_part_hash:'分片哈希不符',
  invalid_backup:'文件认证失败或格式不支持', backup_content:'备份内容不完整或版本不支持',
  backup_header_invalid:'文件头无效', backup_login_failed:'原账号验证失败',
  oss_missing:'未找到分片', oss_denied:'访问被拒绝', oss_auth:'存储凭据错误',
  oss_timeout:'请求超时', oss_network:'存储连接失败', oss_unknown:'存储错误未分类',
};
function describe(code: string) {
  return reasons[code] ? code+'（'+reasons[code]+'）' : code;
}

let recent: BackupTrace | undefined;
export function backupDiagnostic(owner: string) {
  if (!owner || recent?.owner !== owner || Date.now()-recent.start > 3600000) return '';
  return recent.summary();
}
export function backupIssue(error: unknown) {
  const e = error as {code?:unknown; name?:unknown};
  const code = token(e?.code);
  if (/^(backup_|invalid_backup|oss_|connection_error|cancelled|invalid_response|permission_denied|unauthorized|session_expired)/.test(code)) return code;
  return ['TypeError','TimeoutError','AbortError','QuotaExceededError','SecurityError','DataError','NotReadableError'].includes(String(e?.name)) ? String(e.name) : '未知错误';
}
export class BackupTrace {
  readonly start = Date.now();
  stage = '文件头检查';
  job = '';
  auth = '未开始';
  channel = '未开始';
  batch = '';
  attempts = 0;
  polls = 0;
  done = 0;
  client = '';
  oss = '';
  api = '';
  result = '进行中';
  elapsed?: number;
  constructor(readonly owner: string, readonly size: number) { recent = this; }
  finish(result: string) {
    this.elapsed = Date.now()-this.start;
    if (['invalid_backup','backup_content','backup_key_invalid','backup_key_missing','backup_owner_changed'].includes(result)) this.stage='备份认证与校验';
    if (result==='backup_part_hash') this.stage='分片哈希校验';
    this.result = describe(result);
  }
  summary() {
    return [
      '备份导入 '+new Date(this.start).toISOString()+' '+host,
      `任务=${token(this.job)} 阶段=${this.stage} 结果=${this.result} 耗时=${this.elapsed ?? Date.now()-this.start}ms`,
      `账号验证=${this.auth} 上传通道=${this.channel} 字节=${this.done}/${this.size} 分片=${this.batch||'-'}/${Math.ceil(this.size/524288)} 分片发送次数=${this.attempts} 状态请求=${this.polls}`,
      this.client && '最近上传异常='+this.client, this.oss && '最近OSS异常='+this.oss.replace(/oss_[a-z]+$/,describe), this.api && '最近接口异常='+this.api,
    ].filter(Boolean).join(' ');
  }
}
