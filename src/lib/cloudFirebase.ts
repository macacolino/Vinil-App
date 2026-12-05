/**
 * Nuvem no Firebase (Auth com e-mail e senha + Firestore), no plano grátis
 * Spark, que não pausa por inatividade (o Supabase grátis pausava).
 *
 * Estrutura no Firestore, isolada por usuário pelas regras (firestore.rules):
 *   users/{userId}/{artists|albums|copies|settings}/{uid codificado}
 *     { uid, parent_uid, data, updated_at, synced_at }
 *   users/{userId}/tombstones/{tabela:uid codificado}
 *     { uid, table_name, deleted_at, synced_at }
 * synced_at é o relógio do SERVIDOR (serverTimestamp), usado no "o que mudou
 * desde", igual ao trigger do Postgres no Supabase.
 */
import { initializeApp, type FirebaseOptions } from 'firebase/app'
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth'
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDocsFromServer,
  initializeFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  Timestamp,
  where,
  writeBatch,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import type { SyncTable } from '../db/types'
import type { CloudProvider, CloudRow, CloudTombstone, CloudUser } from './cloud'

const PAGE = 500
/** Limite do Firestore é 500 operações por lote; fica abaixo com folga. */
const BATCH = 400
/** Gravações no Firestore só "terminam" com o servidor respondendo; sem rede ficariam esperando para sempre. */
const WRITE_TIMEOUT_MS = 30000

/** Id de documento seguro: o Firestore não aceita "/" e nomes como "." ou "..". */
const docId = (s: string) => encodeURIComponent(s).replace(/\./g, '%2E')

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`A nuvem não respondeu (${what}). Tento de novo depois.`)), WRITE_TIMEOUT_MS)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

function toIso(v: unknown): string | undefined {
  return v instanceof Timestamp ? v.toDate().toISOString() : undefined
}

export function traduzFirebase(err: unknown): Error {
  const code = (err as { code?: string })?.code ?? ''
  const map: Record<string, string> = {
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/wrong-password': 'E-mail ou senha incorretos.',
    'auth/user-not-found': 'E-mail ou senha incorretos.',
    'auth/invalid-email': 'E-mail inválido.',
    'auth/email-already-in-use': 'Já existe uma conta com esse e-mail. Use "Entrar".',
    'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
    'auth/too-many-requests': 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.',
    'auth/network-request-failed': 'Sem conexão com a nuvem.',
    'auth/configuration-not-found': 'O login por e-mail ainda não foi ativado no Firebase (Authentication > Método de login).',
    'auth/operation-not-allowed': 'O login por e-mail e senha está desligado no Firebase (Authentication > Método de login).',
    'permission-denied': 'A nuvem recusou o acesso (regras do Firestore).',
    unavailable: 'Sem conexão com a nuvem.',
  }
  if (map[code]) return new Error(map[code])
  return err instanceof Error ? err : new Error(String(err))
}

export class FirebaseProvider implements CloudProvider {
  private auth: Auth
  private fs: Firestore

  constructor(config: FirebaseOptions, emulator = false) {
    const app = initializeApp(config)
    this.auth = getAuth(app)
    // Sem cache persistente do Firestore: quem guarda os dados no aparelho é o Dexie.
    this.fs = initializeFirestore(app, { ignoreUndefinedProperties: true })
    if (emulator) {
      connectAuthEmulator(this.auth, 'http://127.0.0.1:9099', { disableWarnings: true })
      connectFirestoreEmulator(this.fs, '127.0.0.1', 8080)
    }
  }

  private uidOrThrow(): string {
    const u = this.auth.currentUser
    if (!u) throw new Error('Entre na sua conta para sincronizar.')
    return u.uid
  }

  private col(table: SyncTable) {
    return collection(this.fs, 'users', this.uidOrThrow(), table)
  }

  async signIn(email: string, password: string) {
    try {
      await signInWithEmailAndPassword(this.auth, email, password)
    } catch (err) {
      throw traduzFirebase(err)
    }
  }

  async signUp(email: string, password: string) {
    try {
      await createUserWithEmailAndPassword(this.auth, email, password)
    } catch (err) {
      throw traduzFirebase(err)
    }
    return { needsConfirmation: false }
  }

  async signOut() {
    await signOut(this.auth)
  }

  async getUser(): Promise<CloudUser | null> {
    await this.auth.authStateReady()
    const u = this.auth.currentUser
    return u ? { id: u.uid, email: u.email ?? undefined } : null
  }

  onAuthChange(cb: (user: CloudUser | null) => void) {
    return onAuthStateChanged(this.auth, (u) => cb(u ? { id: u.uid, email: u.email ?? undefined } : null))
  }

  private async commitInBatches<T>(items: T[], apply: (batch: ReturnType<typeof writeBatch>, item: T) => void, what: string) {
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = writeBatch(this.fs)
      for (const item of items.slice(i, i + BATCH)) apply(batch, item)
      try {
        await withTimeout(batch.commit(), what)
      } catch (err) {
        throw traduzFirebase(err)
      }
    }
  }

  async upsert(table: SyncTable, rows: CloudRow[]) {
    const c = this.col(table)
    await this.commitInBatches(
      rows,
      (b, r) => b.set(doc(c, docId(r.uid)), { uid: r.uid, parent_uid: r.parent_uid, data: r.data, updated_at: r.updated_at, synced_at: serverTimestamp() }),
      'gravar',
    )
  }

  async remove(table: SyncTable, uids: string[]) {
    const c = this.col(table)
    await this.commitInBatches(uids, (b, u) => b.delete(doc(c, docId(u))), 'apagar')
  }

  /** Documentos com synced_at depois de `sinceIso`, em ordem, paginados. */
  private async since(table: SyncTable, sinceIso: string): Promise<QueryDocumentSnapshot[]> {
    const c = this.col(table)
    const from = Timestamp.fromDate(new Date(sinceIso))
    const out: QueryDocumentSnapshot[] = []
    let last: QueryDocumentSnapshot | undefined
    for (;;) {
      const q = last
        ? query(c, where('synced_at', '>', from), orderBy('synced_at'), startAfter(last), limit(PAGE))
        : query(c, where('synced_at', '>', from), orderBy('synced_at'), limit(PAGE))
      let snap
      try {
        snap = await getDocsFromServer(q)
      } catch (err) {
        throw traduzFirebase(err)
      }
      out.push(...snap.docs)
      if (snap.docs.length < PAGE) break
      last = snap.docs[snap.docs.length - 1]
    }
    return out
  }

  async fetchSince(table: SyncTable, sinceIso: string): Promise<CloudRow[]> {
    return (await this.since(table, sinceIso)).map((d) => {
      const v = d.data()
      return {
        uid: v.uid as string,
        parent_uid: (v.parent_uid as string | null) ?? null,
        data: v.data as Record<string, unknown>,
        updated_at: v.updated_at as number,
        synced_at: toIso(v.synced_at),
      }
    })
  }

  async upsertTombstones(rows: CloudTombstone[]) {
    const c = this.col('tombstones' as SyncTable)
    await this.commitInBatches(
      rows,
      (b, t) =>
        b.set(doc(c, docId(`${t.table_name}:${t.uid}`)), { uid: t.uid, table_name: t.table_name, deleted_at: t.deleted_at, synced_at: serverTimestamp() }),
      'registrar exclusões',
    )
  }

  async fetchTombstonesSince(sinceIso: string): Promise<CloudTombstone[]> {
    return (await this.since('tombstones' as SyncTable, sinceIso)).map((d) => {
      const v = d.data()
      return { uid: v.uid as string, table_name: v.table_name as SyncTable, deleted_at: v.deleted_at as number, synced_at: toIso(v.synced_at) }
    })
  }
}
