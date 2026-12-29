// Pre-send refusals have no server turn. Keep only a short-lived count on this
// page, scoped to the account and conversation captured before the async check.
type Block = {account:string; conversation:string; at:number};
const blocks: Block[] = [];
export function rememberBlock(account:string, conversation:string) {
  if (!account || !conversation) return;
  blocks.push({account,conversation,at:Date.now()});
  if (blocks.length>100) blocks.shift();
}
export function blockNotice(account:string, conversation?:string, through=Date.now()) {
  if (!account || !conversation) return '';
  const count = blocks.filter(b=>b.account===account && b.conversation===conversation &&
    b.at<=through && b.at>=through-3600000).length;
  return count ? '本机发送前风控：过去 1 小时记录到 '+count+' 次输入拦截（未发给模型）' : '';
}
