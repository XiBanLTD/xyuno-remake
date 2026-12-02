
export interface User {
  id: string; email: string; name: string; bio: string; avatar: string
  personas: {id: string; name: string; description: string}[]
  profileFacts: {id:string;text:string;status:'pending'|'confirmed'|'disabled'}[]
  preferences: {theme: string; allowProfile: boolean; extractProfile?: boolean}
}
export type Kind = 'character' | 'story'
export interface Extra {
  tags:string[]; cover:string; opening:string; personality:string; scene:string
  chapters:{id:string;title:string;body:string}[]; cast:string[]
}
export interface Content { extras?:Extra; title: string; summary: string; body: string; kind: Kind }
export interface Work extends Content {
  id: string; owner: string; revision: number; state: '草稿' | '待审核'
  submission?: Content
}
export interface Publication extends Content {id: string; author: string; cover: string; tag: string}
function unavailable(): never { throw new Error('用户端服务尚未接入。') }
export function useDemo() {
  return {
    user: null as User | null, works: [] as Work[], publications: [] as Publication[], favorites: [] as string[],
    login: async (_email: string, _password: string) => unavailable(),
    register: async (_email: string, _password: string, _name: string) => unavailable(),
    resetPassword: async (_email: string, _password: string) => unavailable(),
    updateUser: (_patch: Partial<User>) => unavailable(),
    reset: unavailable, logout: unavailable, favorite: (_id: string) => unavailable(),
    save: (_content: Content, _original?: Work) => unavailable(),
    remove: (_original: Work) => unavailable(), changeReview: (_original: Work) => unavailable(),
  }
}
export type DemoStore = ReturnType<typeof useDemo>
