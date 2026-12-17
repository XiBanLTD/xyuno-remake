#!/usr/bin/env python3
"""Development supervisor. Own process groups only; never reads old project config."""
import argparse, os, pathlib, secrets, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request
ROOT = pathlib.Path(__file__).resolve().parents[2]
BACKEND = ROOT / 'xyuno-backend'
API = BACKEND / 'services/xinyuzhou-api'
UI = ROOT / 'xyuno-business-admin'

def child_environment(env, name, case_archive_enabled):
    child_env = env.copy()
    if name in ('business-admin', 'frontend'):
        for key in ('WEBAPP2_DATABASE_URL', 'CLIENT_DATABASE_URL', 'WEBAPP2_SERVICE_TOKEN_FILE', 'WEBAPP2_EMAIL_AUTH_CONFIG_FILE'):
            child_env.pop(key, None)
    if name != 'business-admin':
        child_env.pop('BUSINESS_ADMIN_DATABASE_URL', None)
    if name in ('worker', 'frontend'):
        for key in ('ADMIN_SERVICE_TOKEN_FILE', 'ADMIN_CLIENT_ORIGIN'):
            child_env.pop(key, None)
    if name == 'frontend' or not case_archive_enabled:
        for key in ('CASE_ARCHIVE_TOKEN_FILE', 'CASE_ARCHIVE_BUSINESS_ORIGIN'):
            child_env.pop(key, None)
    return child_env


def main():
    parser = argparse.ArgumentParser(description='启动运营前端、business-admin-server、client-server 和唯一 worker；Ctrl-C 全部停止。')
    parser.add_argument('--install', action='store_true', help='重新冻结安装全部依赖')
    parser.add_argument('--migrate', action='store_true', help='启动前显式迁移指定开发数据库')
    parser.add_argument('--check', action='store_true', help='仅检查配置和端口，不连接数据库、不启动服务')
    parser.add_argument('--stage-cases', action='store_true', help='显式回填并开启独立案卷；仅在冻结写入的开发副本使用')
    args = parser.parse_args()
    archive_key = os.environ.get('CASE_ARCHIVE_TOKEN_FILE')
    if args.stage_cases and (not args.migrate or not archive_key):
        raise RuntimeError('--stage-cases 需要 --migrate 与 CASE_ARCHIVE_TOKEN_FILE')
    for command in ('bun', 'npm'):
        if not shutil.which(command): raise RuntimeError('缺少命令：' + command)
    if not os.environ.get('WEBAPP2_DATABASE_URL'): raise RuntimeError('必须配置 WEBAPP2_DATABASE_URL')
    if not os.environ.get('BUSINESS_ADMIN_DATABASE_URL'): raise RuntimeError('必须配置独立的 BUSINESS_ADMIN_DATABASE_URL')
    credential = pathlib.Path(os.environ.get('WEBAPP2_SERVICE_TOKEN_FILE', ''))
    if not credential.is_absolute() or not credential.is_file(): raise RuntimeError('WEBAPP2_SERVICE_TOKEN_FILE 必须是已存在的开发密钥绝对路径')
    if os.environ.get('XINYUZHOU_LEGACY_DATABASE'): raise RuntimeError('拆分服务禁止在线连接旧 SQLite，请先完成离线导入')
    if os.environ.get('XINYUZHOU_LEGACY_MODE', 'none') != 'none': raise RuntimeError('XINYUZHOU_LEGACY_MODE 必须为 none')
    ports = [int(os.environ.get(key, default)) for key, default in [('CLIENT_SERVER_PORT','18085'),('BUSINESS_ADMIN_SERVER_PORT','18087'),('BUSINESS_ADMIN_UI_PORT','5173'),('ADMIN_INTERNAL_PORT','18089')]]
    hosts = [os.environ.get('CLIENT_SERVER_HOST','127.0.0.1'),os.environ.get('BUSINESS_ADMIN_SERVER_HOST','127.0.0.1'),'127.0.0.1','127.0.0.1']
    if archive_key:
        if not pathlib.Path(archive_key).is_absolute() or not pathlib.Path(archive_key).is_file():
            raise RuntimeError('CASE_ARCHIVE_TOKEN_FILE 必须为现有的专用密钥绝对路径')
        ports.append(int(os.environ.get('CASE_ARCHIVE_INTERNAL_PORT','18090')))
        hosts.append('127.0.0.1')
    if len(set(zip(hosts,ports))) != len(ports): raise RuntimeError('服务端口不能重复')
    for host, port in zip(hosts, ports):
        if not 1 <= port <= 65535: raise RuntimeError('无效端口')
        with socket.socket() as sock:
            try: sock.bind((host, port))
            except OSError: raise RuntimeError(f'{host}:{port} 已被占用；不会停止已有服务。') from None
    if args.check:
        print('配置与端口检查通过（未验证数据库、网关或管理服务）。'); return
    processes, logs = [], []
    def stop(_signum=None, _frame=None):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    runtime = ROOT / '.runtime/business'
    runtime.mkdir(parents=True, exist_ok=True)
    os.chmod(runtime, 0o700)
    peer_dir = tempfile.TemporaryDirectory(dir=runtime)
    def run(command, directory):
        # Also track install/migration children, so cancellation cleans only this run.
        child = subprocess.Popen(command, cwd=directory, start_new_session=True)
        processes.append(child)
        code = child.wait()
        if code: raise RuntimeError(f'{directory.name} 命令失败，退出码 {code}')
    try:
        contracts=BACKEND/'packages/xinyuzhou-contracts'
        for directory in (contracts,API,UI):
            if args.install or not (directory/'node_modules').exists(): run(['npm','ci'],directory)
        for name in ('client-server','business-admin-server'):
            run(['bun','install','--frozen-lockfile','--ignore-scripts','--force'],BACKEND/'services'/name)
        if args.migrate:
            run(['bun','run','migrate'],API)
            if archive_key: run(['bun','run','migrate'],BACKEND/'services/business-admin-server')
        if args.stage_cases: run(['bun','run','case-archive','stage'],API)
        env=os.environ.copy()
        token_path = pathlib.Path(peer_dir.name) / 'admin-peer.token'
        with token_path.open('x') as file:
            os.fchmod(file.fileno(), 0o600)
            file.write(secrets.token_hex(32))
        env.update(ADMIN_INTERNAL_PORT=str(ports[3]), ADMIN_INTERNAL_HOST='127.0.0.1',
                   ADMIN_CLIENT_ORIGIN=f'http://127.0.0.1:{ports[3]}', ADMIN_SERVICE_TOKEN_FILE=str(token_path))
        if archive_key:
            env.update(CASE_ARCHIVE_BUSINESS_ORIGIN=f'http://127.0.0.1:{ports[4]}',
                       CASE_ARCHIVE_INTERNAL_HOST='127.0.0.1',CASE_ARCHIVE_INTERNAL_PORT=str(ports[4]))
        if env.get('VITE_ADMIN_AUTH_MODE') != 'legacy':
            origin = env.get('ADMIN_AUTH_ORIGIN') or 'http://127.0.0.1:18086'
            env['ADMIN_AUTH_ORIGIN'] = origin
            env['BUSINESS_ADMIN_AUTH_TARGET'] = origin
        env['BUSINESS_ADMIN_API_TARGET']=f'http://{hosts[1] if hosts[1] != "0.0.0.0" else "127.0.0.1"}:{ports[1]}'
        commands=[('worker',API,['bun','run','start:worker']),('client',BACKEND/'services/client-server',['bun','run','start']),('business-admin',BACKEND/'services/business-admin-server',['bun','run','start']),('frontend',UI,['npm','run','dev','--','--port',str(ports[2]),'--strictPort'])]
        for name,directory,command in commands:
            log=open(runtime/(name+'.log'),'w');os.chmod(log.name,0o600);logs.append(log)
            child_env = child_environment(env, name, bool(archive_key))
            processes.append(subprocess.Popen(command,cwd=directory,env=child_env,stdout=log,stderr=subprocess.STDOUT,start_new_session=True))
        active=processes[-4:]
        urls=[f'http://{h if h != "0.0.0.0" else "127.0.0.1"}:{p}/'+('readyz' if i<2 else '') for i,(h,p) in enumerate(zip(hosts[:3],ports[:3]))]
        deadline=time.monotonic()+60
        while time.monotonic()<deadline:
            if any(p.poll() is not None for p in active): raise RuntimeError('服务提前退出，查看 .runtime/business/ 下日志；已有 worker 时新 worker 会拒绝启动。')
            ready=True
            for url in urls:
                try:
                    with urllib.request.urlopen(url,timeout=1) as response: ready=ready and response.status==200
                except (OSError,TimeoutError): ready=False
            if ready: break
            time.sleep(.25)
        else: raise RuntimeError('60 秒内未就绪；检查开发库迁移、网关和管理服务配置及日志。')
        print(f'运营管理台：http://127.0.0.1:{ports[2]}\n业务管理 API：{urls[1]}\n客户端 API：{urls[0]}\n唯一 worker 已启动。日志：{runtime}\nCtrl-C 停止本次启动的全部进程。',flush=True)
        while True:
            for p in active:
                if p.poll() is not None: raise RuntimeError('一个服务已退出，停止本次其余进程；请检查日志。')
            time.sleep(.5)
    finally:
        for p in reversed(processes):
            if p.poll() is None:
                try: os.killpg(p.pid,signal.SIGTERM)
                except ProcessLookupError: pass
        deadline=time.monotonic()+40
        for p in reversed(processes):
            if p.poll() is None:
                try: p.wait(timeout=max(.1,deadline-time.monotonic()))
                except subprocess.TimeoutExpired:
                    print('进程尚未完成退出，保留运行以避免中断结果未知的操作；PID：'+str(p.pid),file=sys.stderr)
        for log in logs: log.close()
        peer_dir.cleanup()
if __name__=='__main__':
    try: main()
    except KeyboardInterrupt: print('\n已请求停止本次服务。')
    except Exception as error: print(str(error),file=sys.stderr);sys.exit(1)
