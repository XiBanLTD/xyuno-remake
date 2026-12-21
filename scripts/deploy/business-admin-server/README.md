# 部署 business-admin-server

[`deploy-business-admin-server.sh`](./deploy-business-admin-server.sh) 在目标 Linux 服务器安装业务管理后端的独立发布包，使用 systemd 管理单个实例。它不启动运营前端、Client、认证/管理控制面、worker 或网关，默认在停止旧 Business 后执行独立 Business schema 迁移；可显式接入已有 Nginx 和独立认证服务完成初始管理员用户名绑定。它不创建 PostgreSQL 数据库或原平台账号，也不访问任何预设服务器。

## 仅准备测试服务器依赖（手动执行）

[`predeploy-business-admin-server.sh`](./predeploy-business-admin-server.sh) 用于 Ubuntu 24.04 x86_64、systemd 环境的独立内网测试。手动将该脚本和 [`business-admin-server.nginx.conf.example`](./business-admin-server.nginx.conf.example) 复制到目标服务器的同一目录；若在服务器保留仓库目录结构，在仓库根目录执行：

```sh
sudo bash scripts/deploy/business-admin-server/predeploy-business-admin-server.sh \
  --public-ip 10.1.20.50 --disable-ubuntu-default-site
```

若复制到其他目录，将命令中的脚本路径替换为服务器上的实际路径。`--disable-ubuntu-default-site` 用于本次禁用 IPv6 的主机：仅在校验为未修改的 Ubuntu 包默认站点后，将其启用链接移至 `/etc/xyuno/predeploy-backups/ubuntu-default-site`；自定义或已修改的默认站点会报错保留。首次安装 Nginx 若产生新的默认站点，脚本可能中止；按输出核实后再运行同一命令。其他站点和防火墙不自动修改。

脚本安装 apt 依赖和 `/usr/local/bin/bun`（1.4.4），启用并启动 PostgreSQL、Nginx，创建 `xyuno` 系统用户及所需目录。它不打包、上传业务代码，不安装应用依赖，不启动 Business、认证或 Client。生成内容如下：

| 位置 | 内容 |
| --- | --- |
| PostgreSQL 本机实例 | 独立空库与对应角色 `xyuno_test_business`、`xyuno_test_platform` |
| `/etc/xyuno/predeploy-test.json` | 本机生成的测试凭据与续跑状态，仅 root 可读；勿删除或提交 |
| `/etc/xyuno/business-admin-server.env` | Business 测试环境配置，连接本机独立 Business 库 |
| `/etc/xyuno/service-admin.json` | 指向测试平台库的私有配置，含新生成的测试管理口令 |
| `/etc/xyuno/secrets/admin-peer.token` | 专用管理委托令牌；后续 Client 若启用须使用同一令牌 |
| `/etc/xyuno/tls/business-admin.crt`、`business-admin.key` | 对应指定 IPv4 地址的自签证书和私钥 |
| `/srv/releases/business-admin-site.conf` | 尚未启用的 Nginx 候选：HTTPS `8443`，HTTP `8087` 跳转 HTTPS，前端目录 `/srv/xyuno/business-admin` |

重复运行保留已有库内容及本机生成的凭据；配置或资源不兼容时停止，不覆盖接管。凭据只留在服务器私有文件中，脚本不输出其明文。

预部署成功只表示基础环境准备完成。平台空库没有 `platform` schema 或原 `root` 账号，生成管理口令也不会创建账号；后续认证迁移和 `init-root` 仍依赖经过确认的平台初始化来源及已有合格 root，不能直接把空库当成可登录平台。之后再按下文准备发布包、完成平台与认证前置条件、构建并放置前端、发布 Business，并通过 `--nginx-config /srv/releases/business-admin-site.conf` 启用候选。完成这些步骤后才使用 `https://10.1.20.50:8443`，浏览器需信任该自签证书；本次预部署本身不会提供业务页面。

## 准备发布包

在本仓库根目录，使用项目锁定的 Bun 1.4.4：

```sh
bun run xyuno-backend/scripts/package-server.ts business-admin-server /tmp/xyuno-business-release
bash scripts/deploy/business-admin-server/deploy-business-admin-server.sh --help
```

将生成的 `business-admin-server.tgz`、`business-admin-server.tgz.sha256` 和部署脚本复制到目标服务器。使用 Nginx 时同时复制并修改 [`business-admin-server.nginx.conf.example`](./business-admin-server.nginx.conf.example)。发布包包含源码、锁文件、必要 SQL 和本地 vendor 依赖，不包含凭据、数据库及 node_modules。只接收自己通过现有打包器生成的可信发布包；SHA256 校验用于传输完整性，不代表发布者身份验证。依赖在目标 OS/CPU/libc 安装，不复制开发机的原生模块。

## 准备目标服务器

需要 Linux、运行中的 systemd、Bash、Bun 1.4.4、可访问锁文件中的依赖源，以及 `tar`、`sha256sum`、`runuser`、`flock`、`curl`、`ss`（iproute2）等标准命令。部署和停止由 root 执行。脚本固定使用 `/opt/xyuno/business-admin-server` 和 `xyuno-business-admin-server.service`，不要另外用 PM2、cluster 或其他 unit 启动同一服务。

先由服务器管理员创建一个已有的专用非 root 用户，例如 `xyuno`。Bun 必须安装在该用户能访问的绝对路径；不要使用只有 root 可遍历的个人目录。脚本不创建用户、不下载安装 Bun。

参考 [`business-admin-server.env.example`](./business-admin-server.env.example)，在服务器配置私有环境文件，例如 `/etc/xyuno/business-admin-server.env`。推荐环境文件 `root:xyuno`、`0640`，服务用户须能遍历父目录并读取密钥文件。实际的数据库密码和密钥只留在服务器外部配置中；不要将示例中的占位内容投入运行。

环境文件按 **Bun dotenv** 解析，由 `--env-file` 注入，不作为 shell 脚本执行，也不是 systemd EnvironmentFile。值中 `$`、换行、引号等按 Bun dotenv 规则处理，不要依赖当前终端的变量展开；特殊字符密码建议使用编码后的 PostgreSQL URL。环境文件和 Bun 路径不支持空格或特殊字符。

必要配置：

- `BUSINESS_ADMIN_DATABASE_URL`：已创建的独立 Business PostgreSQL；不是 Client 数据库。
- `WEBAPP2_MANAGEMENT_URL`：已有管理控制面。独立 Node 管理认证地址用 `ADMIN_AUTH_ORIGIN` 指定，两个管理端须使用一致的认证服务。
- `ADMIN_CLIENT_ORIGIN`：Client 内部管理接口（默认本机 18089），跨机器必须 HTTPS；本机回环允许 HTTP。Client 与 Business 使用相同专用 `ADMIN_SERVICE_TOKEN_FILE`，不使用用户 SK 或管理登录令牌代替。
- HTTP 默认 `127.0.0.1:18087`，脚本要求该 loopback 主机；通过 Nginx 代理 `/admin/v1`。运营前端使用浏览器前缀 `/api/v1/*`，示例中的对应 location 改写到原 `/admin/v1/*` 与 `/api/*` 并改写会话 Cookie 路径；原 location 保留用于回滚，映射见业务前端 README 的“浏览器 API 前缀”。内网测试示例监听 loopback HTTP 8087，不需要域名或证书。认证相关 `/api/admin-auth` 等路由另对接认证服务，见后端 `deploy/nginx/README.md` 与对应片段。不要直接向公网开放内网监听。
- `BUSINESS_ADMIN_REGISTRATION_APP_ID`：启用注册邀请码时与 Client 一致。

若当前环境已启用独立案卷模式，再配置 `CASE_ARCHIVE_TOKEN_FILE` 和案卷内网监听（默认 `127.0.0.1:18090`）。它与管理委托通道必须使用不同密钥；Client 的 `CASE_ARCHIVE_BUSINESS_ORIGIN` 须与此监听匹配。跨机监听/TLS/网络访问控制按现有环境单独配置。案卷 schema 迁移、历史回填、冻结和切换必须先按照后端 `docs/CASE_ARCHIVE_CUTOVER.md` 单独完成；本脚本不会代劳。未启用案卷模式时，后端既有需要案卷的接口会按业务规则拒绝，不能视为功能完整。

Client 内部服务池先升级、验证，再发布 Business。数据库已创建、备份和共享写入者停用、管理认证和 Client 的真实业务连通性须事先确认，见后端 `docs/CLIENT_ADMIN_HTTP.md`。本次不新增 Client 调度器或 worker。

## 发布与查看

```sh
sudo bash ./deploy-business-admin-server.sh deploy \
  --archive /srv/releases/business-admin-server.tgz \
  --env-file /etc/xyuno/business-admin-server.env \
  --user xyuno --bun /usr/local/bin/bun

bash ./deploy-business-admin-server.sh status
sudo journalctl -u xyuno-business-admin-server.service -n 100 --no-pager
sudo bash ./deploy-business-admin-server.sh stop
```

脚本用部署锁防止同一脚本并发。先验证包与配置，冻结安装生产依赖（禁用 lifecycle scripts），以服务用户验证导入，再停止旧服务、执行 `bun run migrate`，成功后切换 `current`。开启认证初始化时，还会先停止指定认证 unit，迁移认证表并绑定用户名；原本运行的认证 unit 完成后恢复启动，原本停止的保持停止。迁移、初始化失败时不继续切换，服务保持停止。启动后检查 systemd 状态并轮询 `/readyz`，成功后打印本次及上次版本路径。版本目录全部保留，不自动清理；服务会启用开机启动，日志在 journal 中。

停止发送 SIGTERM，沿用后端的 HTTP drain/连接关闭行为；后端单个 HTTP listener 默认 drain 上限 30 秒，案卷内网监听也可能需要排空。systemd 不发送 SIGKILL；脚本最多观察 75 秒，仍未退出就报错并拒绝切换，不终止尚未确认的业务操作。检查日志和实际进程状态后再处理，不能立即并行启动第二份。

`/readyz` 反映当前 Business 数据库状态；启用案卷时还检查案卷 schema。它不证明 Client 内网、认证、邮件、OSS 或网关可用。上线前通过现有管理入口做真实业务验收。

健康检查失败返回非零，保留当前版本和日志，不自动回滚、不重试业务写请求。任何迁移或初始化错误也不自动重试：可能已提交但响应丢失，须先核实迁移登记和审计记录。systemd 设置 `Restart=no`，异常退出由运维核对结果后处理，避免重启掩盖结果未知。启动成功但业务验收失败时也按此原则处理。

## 手工回退与配置修改

先保留并核实失败操作的结果，使用脚本 `stop` 等待实际进程退出。根据部署输出选择已有历史目录，核对该版本与数据库 schema 及当前环境文件兼容后，将 `/opt/xyuno/business-admin-server/current` 指向历史发布目录，再 `systemctl start xyuno-business-admin-server.service` 并检查 `/readyz` 和实际业务。不要回退数据库，不要在旧进程仍存活时切换或启动第二份。

若需修改环境文件，先停止服务，再编辑私有文件并启动、验收；环境文件不会被本脚本覆盖或备份。更换用户、Bun 路径或环境文件路径应重新执行 deploy，以重新进行配置检查和生成 unit。

## 内网 Nginx 代理

未使用上述预部署脚本时，复制示例为 `/srv/releases/business-admin-site.conf`，按实际后端端口修改 upstream。原始示例默认 `listen 127.0.0.1:8087; server_name _;`，无需域名或证书；预部署生成的候选已配置 IP HTTPS 和前端目录，无需重新复制覆盖。它是由现有 Nginx `http {}` 引入的完整 `server {}`；目标目录必须已被主配置 include，端口不可与已有站点冲突。脚本检查整个现有配置，然后在 Business 健康检查成功后安装候选、再次 `nginx -t`，仅通过后 `systemctl reload nginx.service`。

```sh
sudo bash ./deploy-business-admin-server.sh deploy \
  --archive /srv/releases/business-admin-server.tgz \
  --env-file /etc/xyuno/business-admin-server.env --user xyuno \
  --bun /usr/local/bin/bun \
  --nginx-config /srv/releases/business-admin-site.conf \
  --nginx-target /etc/nginx/conf.d/xyuno-business-admin.conf
```

不覆盖无本脚本标记的文件，也不操作其他站点或自动改主配置。新配置不通过时恢复原磁盘文件且不 reload；reload 失败或结果未知时保留候选及原配置备份（路径在 `/opt/xyuno/business-admin-server/nginx-previous.*`），由运维核实实际路由后处理，不自动重发 reload。Nginx 全局配置被其他运维同时修改时，需要人工协调，本部署锁只覆盖本脚本。

示例允许 `/admin/v1/` 与业务端实际使用的认证、管理员、服务连接白名单路径；保留 Host，覆盖 X-Forwarded-For，并关闭代理自动重试。不要用整个 `/api/` 或控制面 `/` 代理替代白名单。按认证配置的 `authTrustedProxies` 将实际 Nginx peer 加入可信代理，原后端鉴权与租户限制仍生效。

示例默认仅代理 API，`/` 返回 404。需要浏览器同源测试时，先独立构建业务前端，将 dist 放到 `/srv/xyuno/business-admin`，再把示例的 `/` location 换成已注释的 `root` / `try_files` 块；脚本不会构建或复制前端。

既有新会话恢复只接受 HTTPS 或 HTTP loopback Origin。直接用 `http://内网IP:8087` 打开新版业务前端，登录恢复链会被拒绝；这里不改认证策略。测试者可以使用服务器 loopback 代理配合 SSH 本地转发：

```sh
ssh -N -L 8087:127.0.0.1:8087 your_user@your_internal_server
# 浏览器访问 http://127.0.0.1:8087（需要已放置前端 dist）。
```

## Database migrate 的边界

每次 deploy 都复用发布包现有 `migrate`，仅在 `BUSINESS_ADMIN_DATABASE_URL` 指定的独立 Business 库迁移 `business_archive`。该入口使用事务、迁移锁、版本及校验和，已有版本不会重复应用；新环境先创建独立 PostgreSQL 数据库和具有建 schema/DDL 权限的专用账号。已有环境必须备份并核对该版本迁移与旧服务兼容性，确认本脚本之外没有其他 Business 写进程；本脚本只停止自己管理的单实例。

Business 主进程停止及端口释放确认失败，就不执行迁移、不切换版本。迁移成功后启动失败，也不会回退数据库；旧版本回退前必须重新确认 schema 兼容。此入口不会迁移 Client 数据库、初始化原 `platform`、执行历史案卷回填、分配 Client node 或代替冻结切换流程。

## 预制初始管理员

管理员认证属于独立 `service-admin-server` 的 `platform` 数据库，Business 包没有认证初始化工具。复用已有平台库、已启用且角色为 `superadmin` 的原 `root` 账号；全新空平台库不满足条件，会明确失败。不能把 Business 库当作平台库，也不能通过本脚本新建 root、提升角色、覆盖密码或替换用户 SK。

先单独生成 `service-admin-server` portable 包，在目标服务器独立目录解压并安装锁定依赖（`bun install --production --frozen-lockfile --ignore-scripts`）。该服务的完整配置、启动 unit 和原管理口令须由服务器管理员准备。本脚本不部署、替代或启用尚未完成验收的管理控制面。认证 unit 必须使用本次 `--user`，且其发布目录和 `SERVICE_ADMIN_CONFIG` 必须与以下参数完全对应；没有该 unit 时会拒绝初始化。

```sh
# 开发机：独立认证工具发布包，不包含凭据。
bun run xyuno-backend/scripts/package-server.ts service-admin-server /tmp/xyuno-auth-release

# 目标服务器：在常规 deploy 命令后附加以下四个参数；可同时附加 Nginx 参数。
sudo bash ./deploy-business-admin-server.sh deploy \
  --archive /srv/releases/business-admin-server.tgz \
  --env-file /etc/xyuno/business-admin-server.env --user xyuno \
  --bun /usr/local/bin/bun \
  --auth-release /opt/xyuno/service-admin-server/current \
  --auth-config /etc/xyuno/service-admin.json \
  --auth-unit xyuno-service-admin-server.service \
  --init-admin your_admin_username
```

用户名须为 3–64 位小写 ASCII 字母、数字、点、下划线或短横线。配置 JSON 结构沿用 [管理认证启动说明](../../../docs/ADMIN_AUTH_STARTUP.md)，`postgres` 指向已有平台库，`rootToken` 是原管理口令；配置文件仅 root/专用服务用户可读，不将凭据放入命令行或提交仓库。

流程在 Business 和指定认证进程完全停止后复用 `admin-auth migrate`，追加已有认证表，再读取原 root。未绑定时调用既有业务 `initializeRoot`（现有 `admin-auth init-root` CLI）；已绑定同名且启用时视为已完成，不重设密码、不新增初始化审计。root 不存在、已停用、角色不符或用户名不同都会失败，不覆盖已有账号。认证失败会保留可能已成功的 Business schema 迁移，需要核实两库状态后继续。任何外部平台写进程也须事先停用。

这一步完成的是**原管理员登录用户名的幂等预置**，没有默认密码，也不自动签发一次性设置凭据。首次密码设置仍按既有流程：用原管理口令登录服务管理端，签发一次性密码设置凭据，再由账号使用者兑换并设置自己的密码。一次性凭据只显示一次，结果未知时用既有核实入口确认；详见上述认证启动说明。代理商仍经原代理商创建和授权流程开通。

## 通过 SSH 上传执行

目标主机和用户名由调用者提供，不在脚本预设；使用 SSH 自身的密码交互或已配置密钥，不把密码放入参数、环境文件或仓库。先在目标准备上述私有配置和依赖，再上传受信任的包与脚本：

```sh
scp scripts/deploy/business-admin-server/deploy-business-admin-server.sh scripts/deploy/business-admin-server/business-admin-server.nginx.conf.example \
  /tmp/xyuno-business-release/business-admin-server.tgz \
  /tmp/xyuno-business-release/business-admin-server.tgz.sha256 \
  your_user@your_internal_server:/srv/releases/
ssh -t your_user@your_internal_server
# 在目标核对并修改配置，然后执行上文 sudo bash /srv/releases/deploy-business-admin-server.sh deploy ...
```
