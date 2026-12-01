import { CallerReadInstructions } from '@xinyuzhou/admin-ui/communication';
import { GuardedDialog } from '@/components/shared/dialog';
import { Button } from '@/components/ui/button';
export function PromptAccessDialog({id,name,version,onClose}:{id:string;name:string;version:number;onClose:()=>void}) {
  return <GuardedDialog wide title={`第三方读取 Prompt v${version}`} onClose={onClose} footer={<Button asChild><a href="/service-connections">配置 Model 调用方</a></Button>}><p className="text-sm text-muted-foreground">第三方使用独立的调用方 Bearer 获取已发布模板。请在服务间通信中创建调用方并明确授权本方案；管理会话和历史出站凭据不能用于此接口。</p><CallerReadInstructions prompts={[{id,name,versions:[version]}]}/></GuardedDialog>;
}
