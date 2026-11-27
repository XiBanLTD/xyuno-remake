export function restrictedSupportPath(method:string,path:string){
    const local=path.replace(/^\/admin\/v1\/product\//,'');
    return path.startsWith('/admin/v1/product/') && ((method==='GET' && /^(session|reviews(?:\/[\w-]+)?|tickets(?:\/events|\/[\w-]+(?:\/assets\/[\w-]+|\/receipt)?)?)$/.test(local)) || (method==='POST' && /^(reviews\/[\w-]+\/decision|tickets\/[\w-]+\/messages)$/.test(local)));
}
