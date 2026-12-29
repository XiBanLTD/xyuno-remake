import { deviceBackupNotice as webNotice, deviceBackupGuide as webGuide, deviceBackupRestore } from '../../../../packages/contracts/runtime/backup-guidance.mjs';
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';

export { deviceBackupRestore };
const notice = '「导出我的数据」只备份当前账号在此应用中的全部聊天、画像和存档，不含创作作品和账号资料。换机或卸载前，请保存 .xybackup 文件。';
const copies = '退出保留已保存的记录。注销不会清除其他设备或已导出的备份。';
export const deviceBackupNotice = () => (playerPlatform ? notice : webNotice) + copies;
export const deviceBackupGuide = () => (playerPlatform ? webGuide.replace(webNotice, notice) : webGuide) + copies;
