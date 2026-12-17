/**
 * Camada de acesso à nuvem. A interface CloudProvider isola o resto do app
 * do provedor (Firebase) e permite um provedor falso nos testes. O SDK só é
 * baixado quando a nuvem é usada.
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

/** Qual nuvem este build usa (só existe o Firebase desde dez/2026). */
export const cloudKind: 'firebase' | null = fbConfig?.projectId ? 'firebase' : null

/**
 * Identifica a nuvem (tipo + projeto). Quando muda, a sincronização reenvia
 * tudo o que está no aparelho para a nuvem nova (ver migrateToProvider em sync.ts).
 */
export const cloudProviderId: string | null = cloudKind === 'firebase' ? `firebase:${fbConfig!.projectId}` : null

/** true quando o build tem alguma nuvem configurada. */
export const cloudConfigured = cloudKind !== null

let provider: CloudProvider | null = null
let loading: Promise<CloudProvider | null> | null = null

/** Provedor da nuvem, ou null quando nenhuma foi configurada. Carrega o SDK na primeira chamada. */
export function getCloud(): Promise<CloudProvider | null> {
  if (provider) return Promise.resolve(provider)
  if (loading) return loading
  if (!cloudKind) return Promise.resolve(null)
  loading = (async () => {
    const { FirebaseProvider } = await import('./cloudFirebase')
    provider = new FirebaseProvider(fbConfig!, import.meta.env.VITE_FIREBASE_EMULATOR === '1')
    return provider
  })()
  return loading
}

/** Usado pelos testes para trocar a nuvem por um provedor em memória. */
export function setCloudProvider(p: CloudProvider | null) {
  provider = p
  loading = null
}
