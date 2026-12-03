import { Badge } from '@/components/ui/badge';
import {object,str,type Row} from '../../infra/api';
export function isSimulatedAccount(row:Row) {return object(object(row.display).local_seed).synthetic===true;}
export function AccountSourceBadge({row}:{row:Row}) {
 return isSimulatedAccount(row)?<Badge variant="outline" title={'批次：'+str(object(object(row.display).local_seed).batch)}>模拟账号</Badge>:null;
}
