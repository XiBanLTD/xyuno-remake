import { SelectControl } from '@xinyuzhou/admin-ui'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import userIcon from "@/assets/icons/user.svg";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { avatarFromFile } from "../shared/account-avatar";
import { authRequest } from "./admin-auth";
import { ApiError, str, type Row } from "../infra/api";
import { useAdmin } from "./session";

export function ProfileAvatar({ src, className }: { src: string; className?: string }) {
  return <Avatar className={className}>
    <AvatarImage src={src || undefined} alt="" className="object-cover" />
    <AvatarFallback className="bg-primary/10 text-primary ring-1 ring-inset ring-primary/20">
      <span aria-hidden="true" className="size-3/5 bg-current" style={{ mask: `url("${userIcon}") center / contain no-repeat` }} />
    </AvatarFallback>
  </Avatar>;
}

async function requestProfile(token: string, changes?: Row) {
  const row = await authRequest("profile", changes ? "POST" : "GET", token, changes);
  if (typeof row.id !== "string" || !Number.isInteger(row.revision))
    throw new ApiError("无法读取个人资料。", 0, "", {}, Boolean(changes));
  return row;
}

export function PersonalProfile({ close }: { close: () => void }) {
  const { token, setProfile } = useAdmin();
  const [profile, setLoaded] = useState<Row>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const legacy = import.meta.env.VITE_BUSINESS_DEMO !== "1" && import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
  useEffect(() => {
    if (legacy) return;
    let active = true;
    setError("");
    requestProfile(token).then(row => {
      if (active) { setLoaded(row); setProfile(row); }
    }, error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [token, legacy, reload, setProfile]);

  if (!profile) return <GuardedDialog title="个人资料" onClose={close}
    footer={error && <Button onClick={() => setReload(n => n + 1)}>重新读取</Button>}>
    <p role="status" className="text-sm">{legacy ? "当前为旧版共享 Token 模式，无法编辑个人资料。" : error || <DeferredLoading>正在读取个人资料…</DeferredLoading>}</p>
  </GuardedDialog>;
  return <ProfileForm profile={profile} close={close}
    saved={row => { setProfile(row); close(); }} />;
}

function ProfileForm({ profile, close, saved }: {
  profile: Row; close: () => void; saved: (row: Row) => void;
}) {
  const { token, loginMethod, passwordSaved, logout } = useAdmin();
  const [name, setName] = useState(str(profile.name));
  const [username, setUsername] = useState(str(profile.username));
  const [email, setEmail] = useState(str(profile.email));
  const [phone, setPhone] = useState(str(profile.phone));
  const [removeMaskedPhone, setRemoveMaskedPhone] = useState(false);
  const maskedOnly = !profile.phone && Boolean(profile.phone_masked);
  const filePicker = useRef<HTMLInputElement>(null);
  const [avatar, setAvatar] = useState(str(profile.avatar));
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [retry, setRetry] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [verify, setVerify] = useState(false);
  const [credential, setCredential] = useState("");
  const [method, setMethod] = useState<"password" | "token">(loginMethod === "token" ? "token" : "password");
  const [error, setError] = useState("");
  const [editingPassword, setEditingPassword] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [passwordProof, setPasswordProof] = useState("");
  const proofIsToken = !profile.password_enabled || loginMethod === "token";
  const rootNeedsPassword = profile.id === "root" && !profile.username && Boolean(username.trim());
  const passwordDraft = Boolean(newPassword || confirmation || passwordProof);
  const changePassword = passwordDraft || rootNeedsPassword;
  const changes: Row = {};
  const values = { name: name.trim(), username: username.trim().toLowerCase(), email: email.trim(), avatar };
  for (const key of Object.keys(values) as (keyof typeof values)[]) {
    if (values[key] !== str(profile[key])) changes[key] = values[key];
  }
  const digits = phone.trim().replace(/^\+86/, "");
  const normalizedPhone = digits ? "+86" + digits : "";
  if (removeMaskedPhone || normalizedPhone !== str(profile.phone)) changes.phone = normalizedPhone;
  const dirty = Object.keys(changes).length > 0 || passwordDraft;
  const busy = saving || processing;
  const locked = busy || unknown;

  async function upload(file: File) {
    setProcessing(true); setError("");
    try { setAvatar(await avatarFromFile(file)); }
    catch (cause) { setError((cause as Error).message); }
    finally { setProcessing(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!dirty || busy || (unknown && !retry) || conflict) return;
    if (changePassword && newPassword !== confirmation) {
      setError("两次输入的新密码不一致。"); return;
    }
    setSaving(true); setRetry(false); setError("");
    try {
      if (verify && !changePassword) {
        await authRequest("reauth", "POST", token, { [method]: credential });
        setVerify(false); setCredential("");
      }
    } catch (cause) {
      setError((cause as Error).message); setSaving(false); return;
    }
    try {
      const result = await requestProfile(token, {
        revision: profile.revision, ...changes,
        ...(changePassword ? { new_password: newPassword, [proofIsToken ? "current_token" : "current_password"]: passwordProof } : {}),
      });
      if (changePassword) {
        if (result.requires_login !== true) throw new ApiError("未能确认密码保存结果。", 0, "", {}, true);
        passwordSaved();
      } else saved(result);
    } catch (cause) {
      const problem = cause as ApiError;
      if (problem.uncertain) setUnknown(true);
      if (!changePassword && problem.status === 403 && problem.message.includes("重新认证")) setVerify(true);
      if (problem.status === 409 && problem.message.includes("资料已更新") && !unknown) setConflict(true);
      setError(problem.message);
    } finally { setSaving(false); }
  }
  async function reconcile() {
    setSaving(true); setError("");
    try {
      const latest = await requestProfile(token);
      if (Object.entries(changes).every(([key, value]) => str(latest[key]) === value && (key !== "phone" || value !== "" || !latest.phone_masked))) saved(latest);
      else if (latest.revision === profile.revision) {
        setRetry(true); setError("尚未查到保存结果，可以继续核实或按原版本再次保存。");
      } else {
        setUnknown(false); setConflict(true);
        setError("资料已被更新，请关闭后重新打开，核对最新资料。");
      }
    } catch (cause) { setError((cause as Error).message); }
    finally { setSaving(false); }
  }

  return <GuardedDialog title="个人资料" onClose={close} dirty={dirty} busy={locked} wide
    footer={<>{unknown && changePassword && <Button onClick={logout}>返回登录核实</Button>}
      {unknown && !changePassword && <Button variant="outline" disabled={busy} onClick={reconcile}>核实保存结果</Button>}
      {!(unknown && changePassword) && <Button type="submit" form="personal-profile" disabled={!dirty || busy || conflict || (unknown && !retry)}>
        {saving ? "处理中…" : retry ? "按原版本保存" : "保存"}</Button>}</>}>
    <form id="personal-profile" onSubmit={save}>
      <fieldset disabled={locked} className="admin-form grid gap-4 text-sm">
        <div className="flex items-center gap-4">
          <button type="button" aria-label={avatar ? "更换头像" : "上传头像"}
            className="shrink-0 cursor-pointer rounded-full hover:ring-2 hover:ring-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={() => filePicker.current?.click()}>
            <ProfileAvatar src={avatar} className="size-16" />
          </button>
          <div className="grid gap-2">
            <span className="text-muted-foreground">{avatar ? "点击头像更换图片" : "点击头像上传图片"}</span>
            {avatar && <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => setAvatar("")}>移除头像</Button>}
            <input ref={filePicker} hidden type="file" aria-label="头像文件" accept="image/png,image/jpeg,image/gif,image/webp" onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void upload(file);
            }} />
            {processing && <span role="status">正在处理头像…</span>}
          </div>
        </div>
        <label className="admin-form-field"><span className="font-medium">显示名称</span><span className="admin-form-control grid gap-1.5"><Input value={name} onChange={event => setName(event.target.value)}
          autoComplete="nickname" required pattern=".*\S.*" title="请输入显示名称" /></span></label>
        <div className="grid content-start gap-1.5">
          <label className="admin-form-field"><span className="font-medium">用户名</span><span className="admin-form-control grid gap-1.5"><Input value={username} onChange={event => setUsername(event.target.value)}
          autoComplete="username" maxLength={64} required={Boolean(profile.username || username || (changePassword && !digits))}
          pattern="[A-Za-z0-9._\-]{3,64}" title="3–64 位字母、数字、点、下划线或短横线" /></span></label>
        </div>
        <label className="admin-form-field"><span className="font-medium">邮箱</span><span className="admin-form-control grid gap-1.5"><Input type="email" autoComplete="email" maxLength={254} value={email}
          onChange={event => setEmail(event.target.value)} /></span></label>
        <div className="admin-form-field">
          <label htmlFor="personal-phone" className="font-medium">手机号</label>
          <div className="admin-form-control grid gap-1.5">
          <Input id="personal-phone" type="tel" autoComplete="tel" value={phone}
            placeholder={maskedOnly && !removeMaskedPhone ? str(profile.phone_masked) : "请输入手机号"}
            onChange={event => { setPhone(event.target.value); setRemoveMaskedPhone(false); }}
            pattern="(\+86)?1[3-9][0-9]{9}" maxLength={14} title="请输入中国大陆手机号，可带 +86 前缀" />
          {maskedOnly && !phone && <Button type="button" size="sm" variant="link" className="justify-self-start px-0"
            onClick={() => setRemoveMaskedPhone(!removeMaskedPhone)}>{removeMaskedPhone ? "保留原号码" : "移除手机号"}</Button>}
          <p className="text-xs text-muted-foreground">保存后可使用此号码和账号密码登录。</p>
          </div>
        </div>
        <div className="grid gap-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">登录密码</span>
            {!editingPassword && !rootNeedsPassword && <Button type="button" size="sm" variant="outline"
              onClick={() => setEditingPassword(true)}>{profile.password_enabled ? "修改密码" : "设置密码"}</Button>}
          </div>
          {(editingPassword || rootNeedsPassword) && <>
            <label className="admin-form-field"><span className="font-medium">{proofIsToken ? "当前管理 Token" : "当前密码"}</span><span className="admin-form-control grid gap-1.5"><Input type="password" autoComplete={proofIsToken ? "off" : "current-password"} value={passwordProof}
                required={changePassword} onChange={e => setPasswordProof(e.target.value)} /></span></label>
            <div className="grid gap-4">
              <label className="admin-form-field"><span className="font-medium">新密码</span><span className="admin-form-control grid gap-1.5"><Input type="password" autoComplete="new-password" minLength={12}
                placeholder="至少 12 个字符" required={changePassword} value={newPassword} onChange={e => setNewPassword(e.target.value)} /></span></label>
              <label className="admin-form-field"><span className="font-medium">确认新密码</span><span className="admin-form-control grid gap-1.5"><Input type="password" autoComplete="new-password"
                required={changePassword} value={confirmation} onChange={e => setConfirmation(e.target.value)} /></span></label>
            </div>
            <p className="text-xs text-muted-foreground">保存新密码后，请重新登录。</p>
          </>}
        </div>
      </fieldset>
      {verify && !changePassword && loginMethod === "sms" && <label className="admin-form-field"><span className="font-medium">验证方式</span><span className="admin-form-control grid gap-1.5"><SelectControl value={method} disabled={busy} onValueChange={e => { setMethod(e as typeof method); setCredential(""); }}>
          <option value="password">管理员密码</option><option value="token">管理 Token</option>
        </SelectControl>
      </span></label>}
      {verify && !changePassword && <label className="admin-form-field"><span className="font-medium">{method === "token" ? "你的管理 Token" : "你的管理员密码"}</span><span className="admin-form-control grid gap-1.5"><Input type="password" autoComplete="off" value={credential} disabled={busy} required onChange={e => setCredential(e.target.value)} /></span></label>}
    </form>
    {unknown && <p role="status" className="text-sm">{changePassword ? "密码保存结果待核实，请返回登录并使用新密码确认。" : "保存结果待核实。"}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </GuardedDialog>;
}
