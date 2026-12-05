import { useState, type FormEvent } from 'react'
import { createLegacySupabase, legacySupabaseAvailable } from '../lib/cloud'
import { recoverFrom, type RecoverResult } from '../lib/recover'
import { syncNow } from '../lib/sync'

/**
 * Card "Recuperar coleção da nuvem antiga": entra no Supabase com a conta
 * antiga, traz de volta o que se perdeu na troca para o Firebase e sai.
 */
export function RecoverCard() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  if (!legacySupabaseAvailable) return null

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg({ text: 'Entrando na nuvem antiga e lendo sua coleção…', ok: true })
    let legacy
    try {
      legacy = await createLegacySupabase()
      await legacy.signIn(email.trim(), password)
      const r: RecoverResult = await recoverFrom(legacy)
      const parts = [
        r.albumsRestored && `${r.albumsRestored} discos com a marca devolvida`,
        r.albumsAdded && `${r.albumsAdded} discos recriados`,
        r.artistsAdded && `${r.artistsAdded} artistas recriados`,
        r.copiesAdded && `${r.copiesAdded} cópias recriadas`,
        r.copiesFilled && `${r.copiesFilled} cópias completadas`,
        r.settingsAdded && `${r.settingsAdded} configurações`,
      ].filter(Boolean)
      setMsg({
        text: parts.length
          ? `Recuperado: ${parts.join(', ')}. Sincronizando com a nuvem nova…`
          : 'Nada para recuperar: este aparelho já tem tudo o que estava na nuvem antiga.',
        ok: true,
      })
      void syncNow()
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), ok: false })
    } finally {
      await legacy?.signOut().catch(() => {})
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Recuperar coleção da nuvem antiga</h2>
      <p className="muted" style={{ marginBottom: 10 }}>
        Traz de volta o que estava no Supabase antes da troca para a nuvem nova: discos marcados, cópias, artistas
        importados. Não apaga nada do que você fez depois. Use o e-mail e a senha da conta antiga.
      </p>
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="rec-email">E-mail da conta antiga</label>
          <input id="rec-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="rec-pass">Senha da conta antiga</label>
          <input id="rec-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <div className="btn-row" style={{ marginTop: 4 }}>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Recuperando…' : 'Recuperar'}
          </button>
        </div>
      </form>
      {msg && (
        <div className={`notice${msg.ok ? ' ok' : ''}`} style={{ marginTop: 12, marginBottom: 0 }}>
          {msg.text}
        </div>
      )}
    </div>
  )
}
