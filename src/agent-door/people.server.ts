import { operatorAuthPeople, type PeopleAdapter, type Person } from '../modules/agent-door/index.ts'
import { authConfig, operatorAuth, type Bindings } from '../auth.server'
import { key, roles, type Row, type State } from '../purse/types'

export function nativePeople(env: Bindings): PeopleAdapter {
  const native=operatorAuthPeople({db:env.DB,allowList:authConfig(env).allowList,session:request=>operatorAuth(env).getSession(request)})
  // The door creates this adapter for each request. Management roles use the
  // same current Business binding as policy references, never a local promotion.
  const businessRoles=new Map<string,'owner'|'editor'|null>()
  const paired=Boolean(env.RER_BUSINESS_TRUST||env.RER_OWNER_CLAIM_ISSUER)
  async function admitted(person: Person|null) {
    if (!person?.active) return null
    // Native owners already have purchasing roles. Other operators need
    // current membership and role definitions for every admission.
    if (person.role !== 'owner') {
      const {results} = await env.DB.prepare(
        "SELECT * FROM p_records WHERE business='main' AND kind IN ('member','accessRole')",
      ).all<Omit<Row, 'value'> & {value: string}>()
      const state: State = new Map(results.map(row => [key(row.kind,row.id), {...row, value: JSON.parse(row.value)}]))
      if (!roles(state,{id:person.id,email:person.email,owner:false,session:'',version:0,dev:false}).length) return null
    }
    const role = paired ? (await native.businessMember!(person))?.role ?? null
      : person.role === 'owner' ? 'owner' : person.role === 'admin' ? 'editor' : null
    businessRoles.set(person.id,role)
    return person
  }
  return { person:async id=>admitted(await native.person(id)), sponsor:async claims=>admitted(await native.sponsor(claims)),
    session:async request=>admitted(await native.session(request)),businessMember:native.businessMember,businessStopped:native.businessStopped,
    businessRole:person=>businessRoles.get(person.id)??null }
}
