// PG13 的增长集合分页用例。放在同一个测试文件里依次执行：端点 fixture 在本机共用同一个 PostgreSQL 服务，
// 分成多个 .test.mjs 会并行占用连接，`bun run test:endpoints` 容易出现 too many clients（53300）。
import './growing-ticket-messages.cases.mjs';
import './growing-conversation-candidates.cases.mjs';
import './growing-conversation-memories.cases.mjs';
import './growing-conversation-shares.cases.mjs';
import './growing-profile-facts.cases.mjs';
