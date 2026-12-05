/**
 * Camada de acesso à nuvem. A interface CloudProvider isola o resto do app
 * do provedor (Firebase; o Supabase fica de reserva) e permite um provedor
 * falso nos testes. O SDK do provedor só é baixado quando a nuvem é usada.
 */
import type { FirebaseOptions } from 'firebase/app'
import type { SyncTable } from '../db/types'
import { FIREBASE_CONFIG } from './firebaseConfig'

export interface CloudUser {
  id: string
  email?: string
}

export interface CloudRow {
  uid: string
  parent_uid: string | null
  data: Record<string, unknown>
  updated_at: number
  /** ISO, preenchido pelo servidor. */
  synced_at?: string
}

export interface CloudTombstone {
  uid: string
  table_name: SyncTable
  deleted_at: number
  synced_at?: string
}

export interface CloudProvider {
  signIn(email: string, password: string): Promise<void>
  signUp(email: string, password: string): Promise<{ needsConfirmation: boolean }>
  signOut(): Promise<void>
  getUser(): Promise<CloudUser | null>
  onAuthChange(cb: (user: CloudUser | null) => void): () => void
  upsert(table: SyncTable, rows: CloudRow[]): Promise<void>
  remove(table: SyncTable, uids: string[]): Promise<void>
  /** Linhas gravadas no servidor depois de `sinceIso`, em ordem crescente de synced_at. */
  fetchSince(table: SyncTable, sinceIso: string): Promise<CloudRow[]>
  upsertTombstones(rows: CloudTombstone[]): Promise<void>
  fetchTombstonesSince(sinceIso: string): Promise<CloudTombstone[]>
}

const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
const url = resolveUrl(import.meta.env.VITE_SUPABASE_URL as string | undefined, anonKey)

/**
 * Endereço do projeto. Se a variável estiver vazia ou errada (por exemplo,
 * com a URL do site), deduz a partir da chave anon: ela é um JWT cujo campo
 * "ref" é o identificador do projeto, e o endereço é sempre
 * https://<ref>.supabase.co.
 */
export function resolveUrl(configured: string | undefined, key: string | undefined): string | undefined {
  const c = configured?.trim().replace(/\/(rest\/v1)?\/?$/, '')
  if (c && /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(c)) return c
  if (!key) return c || undefined
  try {
    const payload = key.split('.')[1]
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    if (typeof json.ref === 'string' && /^[a-z0-9]+$/.test(json.ref)) return `https://${json.ref}.supabase.co`
  } catch {
    /* chave em formato inesperado: fica com o que foi configurado */
  }
  return c || undefined
}

function firebaseConfig(): FirebaseOptions | null {
  const raw = import.meta.env.VITE_FIREBASE_CONFIG as string | undefined
  if (raw) {
    try {
      return JSON.parse(raw) as FirebaseOptions
    } catch {
      /* JSON inválido: usa o do código */
    }
  }
  return FIREBASE_CONFIG
}

const fbConfig = firebaseConfig()
const supabaseConfigured = !!(url && anonKey)

/** Qual nuvem este build usa. O Firebase tem prioridade sobre o Supabase. */
export const cloudKind: 'firebase' | 'supabase' | null = fbConfig?.projectId ? 'firebase' : supabaseConfigured ? 'supabase' : null

/**
 * Identifica a nuvem (tipo + projeto). Quando muda, a sincronização reenvia
 * tudo o que está no aparelho para a nuvem nova (ver migrateToProvider em sync.ts).
 */
export const cloudProviderId: string | null =
  cloudKind === 'firebase' ? `firebase:${fbConfig!.projectId}` : cloudKind === 'supabase' ? `supabase:${url}` : null

/** true quando o build tem alguma nuvem configurada. */
export const cloudConfigured = cloudKind !== null

/** O build ainda tem as chaves do Supabase antigo: dá para recuperar a coleção de lá. */
export const legacySupabaseAvailable = cloudKind === 'firebase' && supabaseConfigured

/** Cliente do Supabase antigo, só para a recuperação (não é a nuvem ativa). */
export async function createLegacySupabase(): Promise<CloudProvider> {
  const { createSupabaseProvider } = await import('./cloudSupabase')
  return createSupabaseProvider(url!, anonKey!)
}

let provider: CloudProvider | null = null
let loading: Promise<CloudProvider | null> | null = null

/** Provedor da nuvem, ou null quando nenhuma foi configurada. Carrega o SDK na primeira chamada. */
export function getCloud(): Promise<CloudProvider | null> {
  if (provider) return Promise.resolve(provider)
  if (loading) return loading
  if (!cloudKind) return Promise.resolve(null)
  loading = (async () => {
    if (cloudKind === 'firebase') {
      const { FirebaseProvider } = await import('./cloudFirebase')
      provider = new FirebaseProvider(fbConfig!, import.meta.env.VITE_FIREBASE_EMULATOR === '1')
    } else {
      const { createSupabaseProvider } = await import('./cloudSupabase')
      provider = createSupabaseProvider(url!, anonKey!)
    }
    return provider
  })()
  return loading
}

/** Usado pelos testes para trocar a nuvem por um provedor em memória. */
export function setCloudProvider(p: CloudProvider | null) {
  provider = p
  loading = null
}
