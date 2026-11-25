import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "../select-control";
import { Field, selectClass } from "./views";
import type { Binding, Catalog, Profile } from "./model";

export function ConfigurationFields({ profile, catalog, protectedClients = [], onChange }: {
  profile: Profile; catalog: Catalog; protectedClients?: Binding[]; onChange: (profile: Profile) => void;
}) {
  const clientRole = profile.direction === "business-to-client" ? "receiver" : "caller";
  const matches = (item: { environment: string; direction: string }) => item.environment === profile.environment && item.direction === profile.direction;
  const presets = catalog.profiles.filter(matches);
  const endpoints = catalog.assets?.endpoints.filter(matches) ?? [...new Set(presets.flatMap(p => p.endpoint_refs))].map(ref => ({ ref }));
  const timeouts = catalog.assets?.timeouts.filter(matches).map(e => e.ref) ?? [...new Set(presets.map(p => p.timeout_profile_ref))];
  const choices = (catalog.assets?.bindings.filter(matches) ?? presets.flatMap(p => p.bindings)).filter(b => b.role === clientRole && b.node_id !== catalog.current_admin?.node_id);
  const admins = profile.bindings.filter(binding => binding.role !== clientRole);
  const clients = profile.bindings.filter(b => b.role === clientRole && b.node_id !== catalog.current_admin?.node_id);
  const update = (index: number, change: Partial<Binding>) => onChange({ ...profile,
    bindings: [...admins, ...clients.map((client, i) => i === index ? { ...client, name: client.name ?? profile.client_names?.[client.node_id] ?? "", ...change, role: clientRole } : client)] });
  return <>
    {profile.endpoint_refs.map((ref, index) => {
      const endpoint = endpoints.find(endpoint => endpoint.ref === ref);
      return <Field key={index} title={index ? `Client 端点 ${index + 1}` : "Client 端点"}>
        <div className="flex gap-2">{endpoints.length ? <SelectControl className={selectClass} value={ref} onValueChange={value => onChange({ ...profile, endpoint_refs: profile.endpoint_refs.map((ref, i) => i === index ? value : ref) })}>
          <option value="">选择已登记端点</option>{!endpoint && ref && <option value={ref}>{ref}（尚未登记）</option>}{endpoints.map(endpoint => <option key={endpoint.ref} value={endpoint.ref}>{'label' in endpoint && endpoint.label ? String(endpoint.label) : endpoint.ref}</option>)}
        </SelectControl> : <Input aria-label={`Client 端点引用 ${index + 1}`} value={ref} placeholder="端点版本引用" onChange={e => onChange({ ...profile, endpoint_refs: profile.endpoint_refs.map((ref, i) => i === index ? e.target.value : ref) })} />}
          {profile.endpoint_refs.length > 1 && <Button variant="outline" onClick={() => onChange({ ...profile, endpoint_refs: profile.endpoint_refs.filter((_, i) => i !== index) })}>移除</Button>}
        </div>
        {endpoint && 'address' in endpoint && endpoint.address ? <small className="text-muted-foreground">{String(endpoint.address)}{'port' in endpoint && endpoint.port ? `:${endpoint.port}` : ""}{'servername' in endpoint && endpoint.servername ? ` · ${endpoint.servername}` : ""}</small> : <small className="text-muted-foreground">端点引用{ref ? `：${ref}` : "，接入后可用于测试"}</small>}
      </Field>;
    })}
    <Button className="justify-self-start" variant="outline" size="sm" onClick={() => onChange({ ...profile, endpoint_refs: [...profile.endpoint_refs, ""] })}>添加 Client 端点</Button>
    <Field title="连接策略">{timeouts.length ? <SelectControl className={selectClass} value={profile.timeout_profile_ref} onValueChange={value => onChange({ ...profile, timeout_profile_ref: value })}>
      <option value="">选择连接策略</option>{!timeouts.includes(profile.timeout_profile_ref) && profile.timeout_profile_ref && <option value={profile.timeout_profile_ref}>{profile.timeout_profile_ref}（尚未登记）</option>}{timeouts.map(ref => <option key={ref} value={ref}>{ref}</option>)}
    </SelectControl> : <Input value={profile.timeout_profile_ref} placeholder="连接超时策略引用" onChange={e => onChange({ ...profile, timeout_profile_ref: e.target.value })} />}</Field>
    {clients.map((client, index) => {
      const protectedClient = protectedClients.some(binding => binding.node_id === client.node_id);
      return <section key={index} className="grid min-w-0 gap-3 rounded-md border p-3" aria-label={`Client 配置 ${index + 1}`}>
      <div className="flex items-center justify-between"><h3 className="font-medium">Client {index + 1}</h3>{clients.length > 1 && <Button variant="ghost" size="sm" disabled={protectedClient} title={protectedClient ? "已启用节点需先完成维护" : undefined} onClick={() => onChange({ ...profile, bindings: [...admins, ...clients.filter((_, i) => i !== index)] })}>移除 Client</Button>}</div>
      {!!choices.length && <Field title="选择 Client"><SelectControl className={selectClass} disabled={protectedClient} value="" onValueChange={value => {
        const { node_id, certificate_ref, certificate, trust_ref, credential_ref } = choices[Number(value)];
        update(index, { node_id, certificate_ref, certificate, trust_ref, credential_ref });
      }}><option value="">选择已接入的 Client</option>{choices.map((b, i) => <option key={i} value={i}>{b.node_id}</option>)}</SelectControl></Field>}
      <Field title="Client 名称"><Input value={client.name ?? profile.client_names?.[client.node_id] ?? ""} maxLength={80} onChange={e => update(index, { name: e.target.value })} /></Field>
      <Field title="Client 标识"><Input disabled={protectedClient} value={client.node_id} placeholder="Client 节点标识" onChange={e => update(index, { node_id: e.target.value, certificate: undefined })} /></Field>
      <Field title="Client 证书"><Input value={client.certificate_ref} placeholder="已安装的证书版本引用" onChange={e => update(index, { certificate_ref: e.target.value, certificate: undefined })} /></Field>
      <Field title="可信证书"><Input value={client.trust_ref} placeholder="已安装的可信证书版本引用" onChange={e => update(index, { trust_ref: e.target.value })} /></Field>
      <Field title="通信凭据"><Input disabled={protectedClient} value={client.credential_ref} placeholder="已安装的凭据版本引用" onChange={e => update(index, { credential_ref: e.target.value })} /></Field>
    </section>; })}
    <Button className="justify-self-start" variant="outline" onClick={() => onChange({ ...profile, bindings: [...admins, ...clients, { node_id: "", name: "", role: clientRole, certificate_ref: "", trust_ref: "", credential_ref: "" }] })}>添加 Client</Button>
  </>;
}
